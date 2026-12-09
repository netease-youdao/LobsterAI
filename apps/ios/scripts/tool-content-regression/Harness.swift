// Exercise identical payloads and equivalent snapshots with reordered object keys.
// Arrays and plain text have meaningful order and must remain untouched.
let payloads = [
    #"{"zeta":9,"alpha":1,"status":"stopped","details":{"z":2,"a":1},"steps":[{"z":3,"a":4},"second","first"],"success":false,"count":10}"#,
    #"{"count":10,"success":false,"steps":[{"a":4,"z":3},"second","first"],"details":{"a":1,"z":2},"status":"stopped","alpha":1,"zeta":9}"#
]
let expected = """
{
  "alpha" : 1,
  "count" : 10,
  "details" : {
    "a" : 1,
    "z" : 2
  },
  "status" : "stopped",
  "steps" : [
    {
      "a" : 4,
      "z" : 3
    },
    "second",
    "first"
  ],
  "success" : false,
  "zeta" : 9
}
"""
for iteration in 0..<500 {
    let payload = payloads[iteration % payloads.count]
    let input = RemoteToolContentFormatter.inputDisplay(toolName: "custom_tool", text: payload)
    let output = RemoteToolContentFormatter.outputDisplay(payload)
    precondition(input == expected, "Tool input reordered on render \(iteration)")
    precondition(output == expected, "Tool output reordered on render \(iteration)")
    let decoded = try! JSONSerialization.jsonObject(with: Data(output.utf8)) as! NSDictionary
    let original = try! JSONSerialization.jsonObject(with: Data(payload.utf8)) as! NSDictionary
    precondition(decoded == original, "Formatting changed payload semantics")
}
let plain = "z last\na first\n  indented\n"
precondition(RemoteToolContentFormatter.inputDisplay(toolName: "custom_tool", text: plain) == plain)
precondition(RemoteToolContentFormatter.outputDisplay(plain) == plain)
precondition(RemoteToolContentFormatter.inputDisplay(
    toolName: "bash", text: #"{"command":"echo z\necho a","timeout":100}"#
) == "echo z\necho a")
for key in ["result", "output", "message", "text"] {
    let data = try! JSONSerialization.data(withJSONObject: [key: plain, "status": "stopped"])
    precondition(RemoteToolContentFormatter.outputDisplay(String(decoding: data, as: UTF8.self)) == plain)
}
print("PASS: 500 stable input/output renders, nested keys, array order, plain multiline text, command summaries and result extraction")

func changes(_ name: String, _ payload: [String: Any]) -> [RemoteToolContentFormatter.FileChange] {
    let data = try! JSONSerialization.data(withJSONObject: payload)
    return RemoteToolContentFormatter.fileChanges(toolName: name, text: String(decoding: data, as: UTF8.self))
}
let edit = changes("Edit", ["file_path": "D:\\agent\\build.js", "old_string": "  old\n", "new_string": "  new\n\n"])
precondition(edit == [.init(before: "  old\n", after: "  new\n\n")])
precondition(changes("edit_file", ["oldText": "old", "newText": "new"]) == [.init(before: "old", after: "new")])
precondition(changes("MultiEdit", ["edits": [
    ["old_string": "", "new_string": "insert"],
    ["old_string": "delete", "new_string": ""],
    ["old_string": "same", "new_string": "same"]
]]) == [.init(before: "", after: "insert"), .init(before: "delete", after: "")])
precondition(changes("Write", ["content": "new file\n"]) == [.init(before: nil, after: "new file\n")])
precondition(changes("Read", ["old_string": "old", "new_string": "new"]).isEmpty)
precondition(RemoteToolContentFormatter.fileChanges(toolName: "Edit", text: "{partial").isEmpty)
let unfamiliar = #"{"path":"file.js","replacement":"keep this visible"}"#
precondition(RemoteToolContentFormatter.inputDisplay(toolName: "Edit", text: unfamiliar) == "file.js")
print("PASS: edit contents, aliases, multiple replacements, insertion, deletion, write, partial JSON and fallback")

// Legacy file payloads and unsupported tools retain their original summaries.
for name in ["Read", "Write", "Edit", "MultiEdit"] {
    precondition(RemoteToolContentFormatter.inputDisplay(toolName: name, text: #"{"file_path":"legacy.js"}"#) == "legacy.js")
}
precondition(changes("Edit", ["old_string": NSNull(), "new_string": "x"]).isEmpty)
precondition(changes("Edit", ["old_string": "x", "new_string": 1]).isEmpty)
precondition(changes("MultiEdit", ["edits": "invalid"]).isEmpty)
precondition(changes("Edit", ["old_string": "same", "new_string": "same"]).isEmpty)
precondition(RemoteToolContentFormatter.fileChanges(toolName: nil, text: "{}").isEmpty)
let longCode = String(repeating: "  let 中文 = \"🦞\";\n", count: 10000)
precondition(changes("Write", ["content": longCode]).first?.after == longCode)
print("PASS: legacy path summaries, malformed fields, unchanged edits and large Unicode content")

// Real remote projection shape: lowercase edit with path + edits[].
for name in ["edit", "edit_file", "MultiEdit"] {
    precondition(changes(name, ["path": "/tmp/example.html", "edits": [
        ["oldText": "removed line", "newText": ""],
        ["oldText": "old font", "newText": "new font"],
        ["oldText": "", "newText": "added line"]
    ]]) == [.init(before: "removed line", after: ""), .init(before: "old font", after: "new font"), .init(before: "", after: "added line")])
}
print("PASS: production edit batches with removal, replacement and insertion")

// Partial and invalid batch payloads must not fabricate changes or crash.
for name in ["edit", "editfile", "multiedit"] {
    for invalid in [NSNull(), "invalid", 42, [], [NSNull()]] as [Any] {
        precondition(changes(name, ["edits": invalid]).isEmpty)
    }
    precondition(changes(name, ["edits": [
        ["oldText": "valid", "newText": "replacement"],
        ["oldText": "missing new value"],
        ["oldText": NSNull(), "newText": "invalid"],
        ["oldText": "unchanged", "newText": "unchanged"]
    ]]) == [.init(before: "valid", after: "replacement")])
}
for name in ["Read", "Bash", "browser", "custom_tool", "Write"] {
    precondition(changes(name, ["edits": [["oldText": "old", "newText": "new"]]]).isEmpty)
}
for (oldKey, newKey) in [("old_string", "new_string"), ("oldText", "newText"), ("old_text", "new_text")] {
    precondition(changes("Edit", [oldKey: "old", newKey: "new"]) == [.init(before: "old", after: "new")])
}
print("PASS: invalid batches, incomplete entries, unrelated tool isolation and all single-edit aliases")

func stats(_ before: String?, _ after: String) -> RemoteToolContentFormatter.DiffStats? {
    RemoteToolContentFormatter.diffStats([.init(before: before, after: after)])
}
precondition(stats("keep\nold\ntail", "keep\nnew\nextra\ntail") == .init(added: 2, removed: 1))
precondition(stats("a\nb\na", "a\na\nb") == .init(added: 1, removed: 1))
precondition(stats("same\n", "same\n") == nil)
precondition(stats(nil, "file\n") == .init(added: 2, removed: 0))
precondition(stats("", "insert") == .init(added: 1, removed: 1)) // desktop counts the empty original line
precondition(stats("remove\n", "") == .init(added: 0, removed: 1))
let largeLines = (0..<800).map { "line \($0)" }.joined(separator: "\n")
precondition(stats(largeLines, "insert\n" + largeLines) == .init(added: 1, removed: 0))
precondition(RemoteToolContentFormatter.diffStats([]) == nil)
precondition(RemoteToolContentFormatter.diffStats([.init(before: "a", after: "b"), .init(before: "c", after: "d\ne")]) == .init(added: 3, removed: 2))
print("PASS: desktop line statistics, shared context, repeats, blank/trailing lines, write, batches and large-input fallback")
