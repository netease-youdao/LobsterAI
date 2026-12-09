import XCTest

final class ConversationShareTests: XCTestCase {
    func message(_ id: String, _ ordinal: Int, role: String = "assistant", run: String = "r", status: String = "completed", state: String = "complete", blocks: [[String: String]] = [["type":"markdown","text":"完整正文"]], preview: String = "") throws -> RemoteMessageItem {
        let object: [String: Any] = ["messageId":id,"ordinal":String(ordinal),"revision":"1","runId":run,"role":role,"status":status,"contentState":state,"createdAt":"2026-11-13T01:00:00Z","projectionVersion":4,"blocks":blocks,"preview":preview]
        return .message(try JSONDecoder().decode(RemoteMessage.self,from:JSONSerialization.data(withJSONObject:object)))
    }
    func testCompleteResponseIncludesEveryFragmentAndDefaultsToQuestion() throws {
        let messages = try [message("q",1,role:"user"),message("a",2),message("b",3),message("c",4)]
        let rows = ConversationShareSelection.make(messages:messages,run:nil)
        XCTAssertEqual(rows.count,2); XCTAssertTrue(rows.allSatisfy(\.eligible))
        XCTAssertEqual(rows[1].messages.map(\.id),["a","b","c"])
        XCTAssertEqual(ConversationShareSelection.defaults(in:rows,messageID:"c"),["q","a"])
    }
    func testNeverDefaultsToQuestionFromAnotherRun() throws {
        let rows = ConversationShareSelection.make(messages:try [message("q",1,role:"user",run:"old"),message("a",2)],run:nil)
        XCTAssertEqual(ConversationShareSelection.defaults(in:rows,messageID:"a"),["a"])
    }
    func testPartialOrStreamingContentIsNeverEligible() throws {
        for item in try [message("a",1,status:"streaming"),message("a",1,state:"desktop_only"),message("a",1,blocks:[],preview:"only a summary"),message("a",1,blocks:[["type":"text","text":"请升级 App 查看完整内容"]])] {
            let rows = ConversationShareSelection.make(messages:[item],run:nil)
            XCTAssertFalse(rows.contains(where: \.eligible))
        }
    }
    func testThinkingAndToolBlocksAreNotExported() throws {
        let item = try message("a",1,blocks:[["type":"thinking","text":"internal"],["type":"tool_input","text":"command"],["type":"markdown","text":"answer"],["type":"attachment","name":"report.pdf"]])
        guard case .message(let value) = item else { return XCTFail() }
        XCTAssertEqual(ConversationShareSelection.blocks(value).map(\.type),["markdown","attachment"])
    }
    func testProcessOnlyPreviewDoesNotBlockCompletedAnswerAndNoticesArePreserved() throws {
        let rows = ConversationShareSelection.make(messages: try [
            message("process",1,blocks:[["type":"thinking","text":"internal"]],preview:"thinking summary"),
            message("answer",2,blocks:[["type":"notice","text":"important notice"],["type":"markdown","text":"final answer"]])],run:nil)
        XCTAssertEqual(rows.count,1); XCTAssertTrue(rows[0].eligible)
        XCTAssertEqual(rows[0].messages.flatMap(ConversationShareSelection.blocks).map(\.type),["notice","markdown"])
    }
    func testReferencedBodyDoesNotRequireInlinePreviewAndActiveRunIsBlocked() throws {
        let json = Data("""
        {"messageId":"a","ordinal":"1","revision":"1","runId":"r","role":"assistant","status":"completed","createdAt":"2026-11-13T00:00:00Z","projectionVersion":4,"blocks":[{"type":"markdown","blockId":"b","contentRef":{"contentId":"c","version":"1","sizeBytes":"10000","sha256":"abc","format":"markdown"}}],"contentState":"complete","preview":"short preview"}
        """.utf8)
        let message = try JSONDecoder().decode(RemoteMessage.self,from:json)
        let rows = ConversationShareSelection.make(messages:[.message(message)],run:nil)
        XCTAssertTrue(rows[0].eligible)
        XCTAssertNotNil(ConversationShareSelection.blocks(message)[0].contentRef)
        XCTAssertNil(ConversationShareSelection.blocks(message)[0].text)
        let run = RemoteSessionRun(runId:"r",status:"running",statusVersion:"1",startedAt:nil,finishedAt:nil,error:nil)
        XCTAssertFalse(ConversationShareSelection.make(messages:[.message(message)],run:run)[0].eligible)
    }
    func testFinishedRunWithStaleStreamingProcessCanShareCompleteAnswer() throws {
        let messages = try [message("q",1,role:"user"),
            message("thinking",2,status:"streaming",blocks:[["type":"thinking","text":"internal"]],preview:"thinking summary"),
            message("tool",3,status:"streaming",blocks:[["type":"tool_output","text":"result"]]),
            message("answer",4)]
        let finished = RemoteSessionRun(runId:"r",status:"succeeded",statusVersion:"3",startedAt:nil,finishedAt:nil,error:nil)
        let rows = ConversationShareSelection.make(messages:messages,run:finished)
        XCTAssertTrue(rows[1].eligible)
        XCTAssertEqual(ConversationShareSelection.defaults(in:rows,messageID:"answer"),["q","thinking"])
        XCTAssertEqual(rows[1].messages.flatMap(ConversationShareSelection.blocks).map(\.type),["markdown"])
        XCTAssertFalse(ConversationShareSelection.make(messages:messages,run:nil)[1].eligible)
        let running = RemoteSessionRun(runId:"r",status:"running",statusVersion:"2",startedAt:nil,finishedAt:nil,error:nil)
        XCTAssertFalse(ConversationShareSelection.make(messages:messages,run:running)[1].eligible)
    }
    func testFinishedRunDoesNotMakeStreamingOrIncompleteExportedContentEligible() throws {
        let finished = RemoteSessionRun(runId:"r",status:"succeeded",statusVersion:"3",startedAt:nil,finishedAt:nil,error:nil)
        for item in try [
            message("a",1,status:"streaming"),
            message("a",1,status:"streaming",blocks:[["type":"thinking","text":"internal"],["type":"markdown","text":"partial answer"]]),
            message("a",1,state:"desktop_only"),
            message("a",1,status:"streaming",blocks:[],preview:"unknown content")
        ] {
            XCTAssertFalse(ConversationShareSelection.make(messages:[item],run:finished).contains(where: \.eligible))
        }
    }
    func testHistoryBoundaryGapAndPartialSnapshotCannotExportIncompleteAnswer() throws {
        let partial = try [message("tail",10),message("q",11,role:"user"),message("answer",12)]
        let rows = ConversationShareSelection.make(messages:partial,run:nil,hasEarlierMessages:true)
        XCTAssertFalse(rows[0].eligible); XCTAssertTrue(rows[1].eligible); XCTAssertTrue(rows[2].eligible)
        let gap = try [message("q",1,role:"user"),message("prefix",2),message("tail",10)]
        XCTAssertFalse(ConversationShareSelection.make(messages:gap,run:nil,hasEarlierMessages:true)[1].eligible)
        XCTAssertFalse(ConversationShareSelection.make(messages:partial,run:nil,isPartial:true).contains(where: \.eligible))
        XCTAssertTrue(ConversationShareSelection.make(messages:partial,run:nil).allSatisfy(\.eligible))
    }
    func testCloudShareRequiresCompleteContentAndMatchingAttachmentVersion() throws {
        let cloud = CloudWorkspace()
        let ref = ["assetId": "original", "version": "2", "sha256": "digest"]
        let messages: [[String: Any]] = [
            ["messageId": "q", "role": "user", "runId": "r", "firstSeq": "1", "text": "Question", "assets": [ref]],
            ["messageId": "thinking", "role": "assistant", "runId": "r", "firstSeq": "2",
             "blocks": [["type": "thinking", "displayKind": "activity", "text": "Searching"],
                        ["type": "thinking", "displayKind": "summary", "text": "Checking the forecast"],
                        ["type": "markdown", "text": ""]]],
            ["messageId": "a", "role": "assistant", "runId": "r", "firstSeq": "3", "text": "Answer"],
            ["messageId": "partial", "role": "assistant", "runId": "r", "firstSeq": "4",
             "contentRef": ["url": "/full", "sizeBytes": "40", "sha256": "digest"]]
        ]
        func page(_ items: [[String: Any]]) -> [String: Any] {
            ["items": items, "snapshotSeq": "4", "snapshotId": "s"]
        }
        func snapshot(_ status: String) throws -> CloudTaskSnapshot {
            let object: [String: Any] = ["task": ["id": "task", "title": "Task", "version": "1", "canContinue": true],
                "snapshotId": "s", "snapshotSeq": "4", "run": ["id": "r", "status": status, "version": "1"],
                "messages": page(messages), "questions": page([]), "tools": page([]), "artifacts": page([])]
            return try JSONDecoder().decode(CloudTaskSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
        }
        func file(_ version: String) throws -> CloudTaskSnapshot.Item {
            let object = ["assetId": "original", "version": version, "sha256": "digest", "fileName": "example.txt"]
            return try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: JSONSerialization.data(withJSONObject: object))
        }
        let completed = try snapshot("succeeded")
        cloud.originalFiles["q"] = [try file("1")]
        XCTAssertEqual(cloud.shareRows(completed).filter(\.eligible).map(\.id), ["a"])
        cloud.originalFiles["q"] = [try file("2")]
        let rows = cloud.shareRows(completed)
        XCTAssertEqual(rows.map(\.id), ["q", "a", "partial"])
        XCTAssertEqual(ConversationShareSelection.defaults(in: rows, messageID: "a"), ["q", "a"])
        XCTAssertEqual(rows.first?.messages.first?.blocks.last?.name, "example.txt")
        XCTAssertEqual(cloud.shareRows(try snapshot("running")).filter(\.eligible).map(\.id), ["q"])
    }

    func testCloudShareKeepsFileOnlyRepliesWhileOmittingEmptyProcessRows() throws {
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data("""
        {
          "task":{"id":"task","title":"Files","version":"1","canContinue":true},
          "snapshotId":"s","snapshotSeq":"4","run":{"id":"r","status":"succeeded","version":"1"},
          "messages":{"snapshotId":"s","snapshotSeq":"4","items":[
            {"messageId":"question","role":"user","runId":"r","firstSeq":"1","text":"Export"},
            {"messageId":"process","role":"assistant","runId":"r","firstSeq":"2",
             "blocks":[{"type":"thinking","text":"Preparing"},{"type":"markdown","text":""}]},
            {"messageId":"result","role":"assistant","runId":"r","firstSeq":"3"}
          ]},
          "artifacts":{"snapshotId":"s","snapshotSeq":"4","items":[
            {"messageId":"result","artifactId":"report","version":"1","fileName":"report.pdf"}
          ]},
          "questions":{"snapshotId":"s","snapshotSeq":"4","items":[]},
          "tools":{"snapshotId":"s","snapshotSeq":"4","items":[]}
        }
        """.utf8))
        let rows = CloudWorkspace().shareRows(snapshot)
        XCTAssertEqual(rows.map(\.id), ["question", "result"])
        let file = try XCTUnwrap(rows.last?.messages.first?.blocks.first)
        XCTAssertEqual(file.type, "artifact")
        XCTAssertEqual(file.name, "report.pdf")
        XCTAssertEqual(ConversationShareSelection.defaults(in: rows, messageID: "result"), ["question", "result"])
    }

    func testStripCoverageAndBudget() throws {
        for height in [1.0,599.1,600,601,11111,32000] {
            let result = try ConversationShareGeometry(height:height)
            XCTAssertEqual(result.strips.first?.lowerBound,0)
            XCTAssertEqual(result.strips.last?.upperBound,Int(ceil(height)))
            XCTAssertEqual(result.strips.reduce(0){$0+$1.count},Int(ceil(height)))
            XCTAssertLessThanOrEqual(result.pixelWidth*result.pixelHeight,24_000_000)
            for pair in zip(result.strips,result.strips.dropFirst()) { XCTAssertEqual(pair.0.upperBound,pair.1.lowerBound) }
        }
        for height in [Double.nan,.infinity,-1,0,32001,100001] { XCTAssertThrowsError(try ConversationShareGeometry(height:height)) }
    }
}
