import XCTest

final class PurchaseUITests: XCTestCase {
    func testFirstLoadRetryAndEmptyRestoreKeepExistingMembership() {
        let app = XCUIApplication()
        app.launchArguments = ["--first-catalog-timeout", "--current-standard", "--english"]
        app.launch()
        let retry = app.buttons["Retry"]
        XCTAssertTrue(retry.waitForExistence(timeout: 8))
        retry.tap()
        XCTAssertTrue(app.buttons["Subscribed"].waitForExistence(timeout: 8))
        app.buttons["Restore Purchases"].tap()
        let message = app.staticTexts["No active subscription was found to restore for this Apple Account. Your LobsterAI membership is still active."]
        XCTAssertTrue(message.waitForExistence(timeout: 8))
    }

    func testRenewalTransitionCanBeCheckedThenResolvesToCurrentPlanOrResubscribe() {
        for expired in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = expired ? ["--renewal-transition", "--renewal-expired"] : ["--renewal-transition"]
            app.launch()
            XCTAssertTrue(app.buttons["下次续订生效"].waitForExistence(timeout: 8))
            app.buttons["同意订阅服务条款和会员自动续费规则"].tap()
            let advance = app.buttons["Advance renewal"]
            advance.tap()
            let check = app.buttons["刷新订阅状态"]
            XCTAssertTrue(check.waitForExistence(timeout: 8))
            XCTAssertTrue(check.isEnabled)
            XCTAssertFalse(app.buttons["立即订阅"].exists)
            check.tap()
            XCTAssertTrue(check.waitForExistence(timeout: 8))
            advance.tap()
            let resolved = app.buttons[expired ? "立即订阅" : "已订阅"]
            XCTAssertTrue(resolved.waitForExistence(timeout: 8))
            XCTAssertEqual(resolved.isEnabled, expired)
            app.terminate()
        }
    }
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    func testFailedAppleSyncCanRetryAndStillChecksOwnership() {
        let app = XCUIApplication()
        app.launchArguments = ["--empty-history", "--first-sync-error"]
        app.launch()
        let agreement = app.buttons["同意订阅服务条款和会员自动续费规则"]
        XCTAssertTrue(agreement.waitForExistence(timeout: 8))
        agreement.tap()
        app.buttons["立即订阅"].tap()
        let sync = app.buttons["核对购买记录并继续"]
        XCTAssertTrue(sync.waitForExistence(timeout: 8))
        sync.tap()
        XCTAssertTrue(app.staticTexts["暂时无法完整读取 Apple 订阅记录，请稍后重试。尚未发起购买。"].waitForExistence(timeout: 8))
        capture("apple-sync-failure-before-payment")
        app.buttons["完成"].tap()
        XCTAssertTrue(sync.isEnabled && sync.isHittable)
        sync.tap()
        XCTAssertTrue(app.staticTexts["此 Apple 订阅已关联其他 LobsterAI 账号，请使用原账号或联系客服。尚未发起购买。"].waitForExistence(timeout: 8))
    }

    func testEmptyHistoryOffersExplicitAppleSyncBeforePreflightConflict() {
        let app = XCUIApplication()
        app.launchArguments = ["--empty-history"]
        app.launch()
        let agreement = app.buttons["同意订阅服务条款和会员自动续费规则"]
        XCTAssertTrue(agreement.waitForExistence(timeout: 8))
        agreement.tap()
        app.buttons["立即订阅"].tap()
        let sync = app.buttons["核对购买记录并继续"]
        XCTAssertTrue(sync.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["核对通过后，将打开 Apple 付款确认页。"].exists)
        XCTAssertFalse(app.staticTexts["订阅检查未通过"].exists)
        capture("empty-history-before-explicit-sync")
        sync.tap()
        XCTAssertTrue(app.staticTexts["订阅检查未通过"].waitForExistence(timeout: 8))
        capture("foreign-chain-after-explicit-sync")
    }

    func testPurchaseHistoryDeadlineRestoresCheckoutWhileOldReadIsStillSuspended() {
        let app = XCUIApplication()
        app.launchArguments = ["--legacy-unknown", "--english", "--slow-first-history"]
        app.launch()
        let elite = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Elite,")).firstMatch
        XCTAssertTrue(elite.waitForExistence(timeout: 8))
        elite.tap()
        app.buttons["Agree to the subscription terms and membership auto-renewal rules"].tap()
        let buy = app.buttons["Subscribe now"]
        buy.tap()
        let done = app.buttons["Done"]
        XCTAssertTrue(done.waitForExistence(timeout: 8))
        done.tap()
        XCTAssertTrue(buy.isEnabled)
        buy.tap()
        XCTAssertTrue(app.buttons["Awaiting Apple approval"].waitForExistence(timeout: 8))
    }

    func testFailedHistoryReadOffersHistoryCheckThenRequiresConsentAndANewTapToBuy() {
        let app = XCUIApplication()
        app.launchArguments = ["--legacy-unknown", "--english", "--read-error-at-entry"]
        app.launch()
        let elite = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Elite,")).firstMatch
        XCTAssertTrue(elite.waitForExistence(timeout: 8))
        elite.tap()
        let check = app.buttons["Check Apple Purchase History"]
        XCTAssertTrue(check.waitForExistence(timeout: 8))
        XCTAssertTrue(check.isEnabled)
        XCTAssertFalse(app.staticTexts["Subscription plans could not be loaded. Please try again."].exists)
        XCTAssertTrue(app.buttons["Restore Purchases"].isEnabled)
        check.tap()
        XCTAssertTrue(check.waitForExistence(timeout: 8))
        let available = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in check.exists && check.isEnabled }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [available], timeout: 8), .completed)
        check.tap()
        let buy = app.buttons["Subscribe now"]
        XCTAssertTrue(buy.waitForExistence(timeout: 8))
        XCTAssertFalse(buy.isEnabled)
        XCTAssertFalse(app.buttons["Awaiting Apple approval"].exists)
        app.buttons["Agree to the subscription terms and membership auto-renewal rules"].tap()
        XCTAssertTrue(buy.isEnabled)
        buy.tap()
        XCTAssertTrue(app.buttons["Awaiting Apple approval"].waitForExistence(timeout: 8))
    }

    func testPersistentUnverifiedHistoryCanReachPurchaseOnlyAfterServerAllows() {
        for reject in [true, false] {
            let app = XCUIApplication()
            app.launchArguments = ["--legacy-unknown", "--english", "--persistent-unverified"]
            if reject { app.launchArguments.append("--invalid-server-proof") }
            app.launch()
            let elite = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Elite,")).firstMatch
            XCTAssertTrue(elite.waitForExistence(timeout: 8))
            elite.tap()
            let buy = app.buttons["Subscribe now"]
            XCTAssertFalse(buy.isEnabled)
            app.buttons["Agree to the subscription terms and membership auto-renewal rules"].tap()
            XCTAssertTrue(buy.isEnabled)
            buy.tap()
            if reject {
                let explanation = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "A previous Apple purchase could not be verified")).firstMatch
                XCTAssertTrue(explanation.waitForExistence(timeout: 8))
                XCTAssertFalse(app.buttons["Awaiting Apple approval"].exists)
                app.buttons["Done"].tap()
                XCTAssertTrue(buy.isEnabled)
            } else {
                XCTAssertTrue(app.buttons["Awaiting Apple approval"].waitForExistence(timeout: 8))
            }
            app.terminate()
        }
    }

    func testReviewCheckoutWithUnknownOldTransactionCanProceedAfterAllowedPreflight() {
        let app = XCUIApplication()
        app.launchArguments = ["--legacy-unknown", "--english"]
        app.launch()
        let elite = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Elite,")).firstMatch
        XCTAssertTrue(elite.waitForExistence(timeout: 8))
        elite.tap()
        let consent = app.buttons["Agree to the subscription terms and membership auto-renewal rules"]
        XCTAssertTrue(consent.waitForExistence(timeout: 8))
        consent.tap()
        let subscribe = app.buttons["Subscribe now"]
        XCTAssertTrue(subscribe.isEnabled)
        XCTAssertFalse(app.buttons["Restore purchases to verify"].exists)
        XCTAssertTrue(app.buttons["Restore Purchases"].isEnabled)
        subscribe.tap()
        XCTAssertTrue(app.buttons["Awaiting Apple approval"].waitForExistence(timeout: 8))
        capture("review-unknown-history-allowed")
    }

    func testChangingPlanOrWithdrawingConsentDuringPreflightRequiresAnotherTapToBuy() {
        for withdrawConsent in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = ["--legacy-unknown", "--english", "--delayed-preflight"]
            app.launch()
            let elite = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Elite,")).firstMatch
            let advanced = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Advanced,")).firstMatch
            let consent = app.buttons["Agree to the subscription terms and membership auto-renewal rules"]
            let buy = app.buttons["Subscribe now"]
            XCTAssertTrue(elite.waitForExistence(timeout: 8))
            elite.tap()
            consent.tap()
            buy.tap()
            let checking = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Checking subscription")).firstMatch
            XCTAssertTrue(checking.waitForExistence(timeout: 4))
            if withdrawConsent { consent.tap() } else { advanced.tap() }
            XCTAssertTrue(buy.waitForExistence(timeout: 10))
            XCTAssertEqual(buy.isEnabled, !withdrawConsent)
            XCTAssertFalse(app.buttons["Awaiting Apple approval"].exists)
            if withdrawConsent { consent.tap() } else { elite.tap() }
            buy.tap()
            XCTAssertTrue(app.buttons["Awaiting Apple approval"].waitForExistence(timeout: 10))
            app.terminate()
        }
    }

    func testActiveStandardKeepsAllThreeUpgradesReachable() {
        let app = XCUIApplication()
        app.launchArguments = ["--legacy-unknown", "--current-standard", "--english"]
        app.launch()
        let current = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Standard,")).firstMatch
        XCTAssertTrue(current.waitForExistence(timeout: 8))
        current.tap()
        let subscribed = app.buttons["Subscribed"]
        XCTAssertTrue(subscribed.exists && !subscribed.isEnabled)
        app.buttons["Agree to the subscription terms and membership auto-renewal rules"].tap()
        for title in ["Advanced", "Professional", "Elite"] {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch.tap()
            let change = app.buttons["Change plan"]
            XCTAssertTrue(change.isHittable && change.isEnabled)
            XCTAssertTrue(app.staticTexts["Check the Apple confirmation screen for when your plan change takes effect and its price."].exists)
        }
        app.buttons["Change plan"].tap()
        XCTAssertTrue(app.buttons["Awaiting Apple approval"].waitForExistence(timeout: 8))
    }

    func testHistoricalSupportKeepsCurrentAppleSyncGuidanceVisible() {
        let app = XCUIApplication()
        app.launchArguments = ["--support", "--empty-history"]
        app.launch()
        let history = app.buttons["之前的购买待核实"]
        XCTAssertTrue(history.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["刷新购买状态"].isHittable)
        app.buttons["同意订阅服务条款和会员自动续费规则"].tap()
        app.buttons["立即订阅"].tap()
        let sync = app.buttons["核对购买记录并继续"]
        XCTAssertTrue(sync.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["核对通过后，将打开 Apple 付款确认页。"].exists)
        history.tap()
        XCTAssertTrue(app.buttons["复制客服核实编号"].isHittable)
        sync.tap()
        XCTAssertTrue(app.staticTexts["订阅检查未通过"].waitForExistence(timeout: 8))
    }

    func testDowngradeCanRecheckWithoutAgreementAndKeepsRestoreAvailable() {
        let app = XCUIApplication()
        app.launchArguments = ["--downgrade-syncing"]
        app.launch()
        let recheck = app.buttons["刷新订阅状态"]
        XCTAssertTrue(recheck.waitForExistence(timeout: 8))
        XCTAssertTrue(recheck.isEnabled)
        let manage = app.buttons["管理 Apple 订阅"]
        let restore = app.buttons["恢复购买"]
        XCTAssertTrue(manage.isHittable && restore.isHittable)
        XCTAssertEqual(restore.frame.midY, manage.frame.midY, accuracy: 1)
        XCTAssertGreaterThanOrEqual(manage.frame.minX - restore.frame.maxX, 8)
        XCTAssertGreaterThanOrEqual(min(restore.frame.height, manage.frame.height), 44)
        XCTAssertTrue(app.staticTexts["正在确认下次续订的套餐。当前套餐仍可使用。"].exists)
        recheck.tap()
        XCTAssertTrue(app.buttons["下次续订生效"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["恢复购买"].isEnabled)
    }

    func testExpiryReadFailureKeepsRestoreAvailableAndCanRefreshWithoutRelaunch() {
        let app = XCUIApplication()
        app.launchArguments = ["--expiry-recheck"]
        app.launch()
        let stale = app.staticTexts["会员状态暂未更新。"]
        XCTAssertTrue(stale.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["恢复购买"].isEnabled)
        app.buttons["Restore fixture network"].tap()
        let recheck = app.buttons["重新检查"]
        XCTAssertTrue(recheck.exists && recheck.isEnabled)
        recheck.tap()
        XCTAssertTrue(app.buttons["立即订阅"].waitForExistence(timeout: 8))
        XCTAssertTrue(stale.waitForNonExistence(timeout: 8))
        XCTAssertTrue(app.buttons["恢复购买"].isEnabled)
    }

    func testAutomaticAvailabilityKeepsSelectionConsentAndScrollWithoutSpinner() {
        let app = XCUIApplication(); app.launchArguments = ["--auto-availability", "--compact"]; app.launch()
        let advanced = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "进阶版, ¥99")).firstMatch
        XCTAssertTrue(advanced.waitForExistence(timeout: 8))
        advanced.tap()
        let agreement = app.buttons["同意订阅服务条款和会员自动续费规则"]
        agreement.tap()
        let subscribe = app.buttons["立即订阅"]
        let notice = app.staticTexts["该套餐暂时无法订阅，请稍后重试。"]
        XCTAssertTrue(notice.exists)
        XCTAssertFalse(subscribe.isEnabled)
        let scroll = app.scrollViews.firstMatch
        let initialPosition = advanced.frame.minY
        // Stay away from the bottom boundary: removing the unavailable notice
        // enlarges the viewport, which naturally reduces its maximum scroll offset.
        scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.55))
            .press(forDuration: 0.1, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.50)),
                   withVelocity: .slow, thenHoldForDuration: 0.5)
        let position = advanced.frame.minY
        XCTAssertLessThan(position, initialPosition - 10, "exercise a real scroll offset before the response arrives")
        capture("availability-before")
        // The companion large-text test covers repeated unchanged responses.
        // Here check that an availability change preserves the user's choices.
        XCTAssertTrue(advanced.isSelected)
        XCTAssertEqual(agreement.value as? String, "已同意")
        XCTAssertTrue(app.buttons["重新检查"].isEnabled)
        XCTAssertEqual(app.activityIndicators.count, 0)
        XCTAssertTrue(notice.waitForNonExistence(timeout: 25))
        XCTAssertTrue(subscribe.isEnabled)
        XCTAssertTrue(advanced.isSelected)
        XCTAssertEqual(agreement.value as? String, "已同意")
        XCTAssertEqual(advanced.frame.minY, position, accuracy: 2)
        XCTAssertEqual(app.activityIndicators.count, 0)
        capture("availability-recovered")
    }

    func testUnchangedAvailabilityPreservesCompactLargeTextInteraction() {
        let app = XCUIApplication()
        app.launchArguments = ["--auto-availability", "--stay-unavailable", "--compact", "--large", "--dark"]
        app.launch()
        let agreement = app.buttons["同意订阅服务条款和会员自动续费规则"]
        XCTAssertTrue(agreement.waitForExistence(timeout: 8))
        let scroll = app.scrollViews.firstMatch
        for _ in 0..<35 {
            if agreement.isHittable && scroll.frame.insetBy(dx: 0, dy: 8).contains(agreement.frame) { break }
            scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.75))
                .press(forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        }
        XCTAssertTrue(agreement.isHittable)
        agreement.tap()
        let position = agreement.frame.minY
        RunLoop.current.run(until: Date().addingTimeInterval(11))
        XCTAssertEqual(agreement.value as? String, "已同意")
        XCTAssertEqual(agreement.frame.minY, position, accuracy: 2)
        XCTAssertEqual(app.activityIndicators.count, 0)
        XCTAssertFalse(app.buttons["立即订阅"].isEnabled)
        capture("availability-unchanged-large-dark")
    }

    func testUnconfirmedRequestShowsPersistentHintAndRestoreRemovesIt() {
        for english in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = ["--unconfirmed"] + (english ? ["--english", "--dark"] : [])
            app.launch()
            let notice = app.staticTexts["purchase.checkout.notice"]
            XCTAssertTrue(notice.waitForExistence(timeout: 8))
            XCTAssertEqual(notice.label, english
                ? "To check a previous purchase, tap Restore Purchases below."
                : "如需查询上次购买的结果，请点下方的「恢复购买」。")
            XCTAssertTrue(notice.isHittable)
            let agreement = app.buttons[english ? "Agree to the subscription terms and membership auto-renewal rules" : "同意订阅服务条款和会员自动续费规则"]
            agreement.tap()
            XCTAssertTrue(app.buttons[english ? "Subscribe now" : "立即订阅"].isEnabled)
            let restore = app.buttons[english ? "Restore Purchases" : "恢复购买"]
            XCTAssertTrue(restore.isHittable)
            capture(english ? "unconfirmed-english-dark" : "unconfirmed-chinese")
            app.terminate(); app.launch()
            XCTAssertTrue(notice.waitForExistence(timeout: 8))
            restore.tap()
            XCTAssertTrue(notice.waitForNonExistence(timeout: 8))
            capture(english ? "unconfirmed-restored-english" : "unconfirmed-restored-chinese")
            app.terminate()
        }
    }

    func testUnconfirmedHintAndRestoreRemainReachableWithLargeText() {
        let app = XCUIApplication()
        app.launchArguments = ["--unconfirmed", "--large", "--compact", "--english"]
        app.launch()
        let notice = app.staticTexts["purchase.checkout.notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 8))
        let scroll = app.scrollViews.firstMatch
        for element in [notice, app.buttons["Restore Purchases"]] {
            for _ in 0..<35 {
                let viewport = scroll.frame
                let frame = element.frame
                if element.isHittable && viewport.contains(frame) { break }
                // Stop each drag before releasing so momentum cannot overshoot the label.
                let endY = frame.minY < viewport.minY ? 0.72 : 0.38
                scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
                    .press(forDuration: 0.1,
                           thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: endY)),
                           withVelocity: .slow, thenHoldForDuration: 0.4)
            }
            XCTAssertTrue(element.isHittable)
            XCTAssertTrue(scroll.frame.contains(element.frame), "\(element.identifier) frame \(element.frame) in viewport \(scroll.frame)")
            capture(element == notice ? "unconfirmed-large-hint" : "unconfirmed-large-restore")
        }
    }

    func testForeignRestoreKeepsAccountConflictInsteadOfEmptySuccess() {
        let app = XCUIApplication(); app.launchArguments = ["--foreign-restore"]; app.launch()
        let restore = app.buttons["恢复购买"]
        XCTAssertTrue(restore.waitForExistence(timeout: 8))
        XCTAssertTrue(restore.isEnabled)
        restore.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "检测到关联其他 App 账号的订阅")).firstMatch.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["完成"].exists)
        XCTAssertFalse(app.scrollViews["lobster.alert"].buttons["重试"].exists)
        capture("restore-account-conflict")
    }

    func testAppleApprovalExplanationPersistsAfterRestoreAndRelaunch() {
        for english in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = ["--approval"] + (english ? ["--english", "--dark"] : [])
            app.launch()
            let explanation = app.staticTexts["purchase.checkout.notice"]
            XCTAssertTrue(explanation.waitForExistence(timeout: 8))
            let restore = app.buttons[english ? "Restore Purchases" : "恢复购买"]
            restore.tap()
            // The explanation remains when transient restore feedback disappears.
            sleep(3)
            XCTAssertTrue(explanation.exists)
            XCTAssertTrue(restore.isEnabled)
            capture(english ? "approval-english-dark" : "approval-chinese")
            app.terminate(); app.launch()
            XCTAssertTrue(explanation.waitForExistence(timeout: 8))
            app.terminate()
        }
    }

    func testPreflightConflictUsesThemedDialogWithoutContactAction() {
        let app = XCUIApplication(); app.launch()
        XCTAssertTrue(app.staticTexts["订阅检查未通过"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "此 Apple 订阅已关联其他")).firstMatch.exists)
        XCTAssertFalse(app.buttons["联系客服"].exists)
        capture("preflight-conflict-light")
        app.buttons["完成"].tap()
        XCTAssertFalse(app.staticTexts["订阅检查未通过"].exists)
    }
    func testOwnershipReviewAndThrownPurchaseKeepRestoreAvailable() {
        for (scenario, title) in [("--ownership-review", "订阅检查未通过"), ("--purchase-request-failure", "订阅未完成")] {
            let app = XCUIApplication()
            app.launchArguments = [scenario]
            app.launch()
            let consent = app.buttons["同意订阅服务条款和会员自动续费规则"]
            XCTAssertTrue(consent.waitForExistence(timeout: 8))
            consent.tap()
            let subscribe = app.buttons["立即订阅"]
            subscribe.tap()
            let heading = app.staticTexts[title]
            XCTAssertTrue(heading.waitForExistence(timeout: 8))
            let dialog = app.scrollViews["lobster.alert"]
            if scenario == "--ownership-review" {
                let done = dialog.buttons["完成"]
                XCTAssertTrue(done.isHittable)
                done.tap()
                XCTAssertTrue(heading.waitForNonExistence(timeout: 5))
                subscribe.tap()
                XCTAssertTrue(heading.waitForExistence(timeout: 8))
                dialog.buttons["恢复购买"].tap()
            } else {
                XCTAssertTrue(dialog.buttons["重试"].isHittable)
                dialog.buttons["取消"].tap()
                XCTAssertTrue(subscribe.isEnabled && subscribe.isHittable)
                app.buttons["恢复购买"].tap()
            }
            XCTAssertTrue(app.staticTexts["暂无有效订阅"].waitForExistence(timeout: 8))
            app.terminate()
        }
    }

    func testCheckingShowsProgressAndCannotSubmitAgain() {
        let app = XCUIApplication(); app.launchArguments = ["--checking"]; app.launch()
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "正在检查订阅")).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 8))
        XCTAssertFalse(button.isEnabled)
        capture("preflight-checking")
    }
    func testPaidConflictLightAndDarkKeepsReferenceCopyable() {
        for dark in [false, true] {
            let app = XCUIApplication(); app.launchArguments = ["--support"] + (dark ? ["--dark"] : []); app.launch()
            let reference = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "SUPPORT-EXAMPLE-0001")).firstMatch
            let history = app.buttons["之前的购买待核实"]
            XCTAssertTrue(history.waitForExistence(timeout: 8))
            XCTAssertFalse(reference.isHittable)
            history.tap()
            XCTAssertTrue(reference.waitForExistence(timeout: 8))
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "请勿重复购买")).firstMatch.exists)
            XCTAssertFalse(app.buttons["联系客服"].exists)
            XCTAssertTrue(app.buttons["刷新购买状态"].isHittable)
            XCTAssertTrue(app.buttons["恢复购买"].isHittable)
            capture(dark ? "support-dark" : "support-light")
            let copy = app.buttons["复制客服核实编号"]
            XCTAssertTrue(copy.exists)
            copy.tap()
            XCTAssertTrue(app.buttons["已复制"].waitForExistence(timeout: 3))
            app.terminate()
        }
    }
    func testCheckingStatusResolvesSupportWithoutAppleRestore() {
        let app = XCUIApplication(); app.launchArguments = ["--support", "--status-completed"]; app.launch()
        let history = app.buttons["之前的购买待核实"]
        XCTAssertTrue(history.waitForExistence(timeout: 8))
        history.tap()
        let check = app.buttons["刷新购买状态"]
        XCTAssertTrue(check.waitForExistence(timeout: 8))
        XCTAssertTrue(check.isEnabled)
        check.tap()
        let reference = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "SUPPORT-EXAMPLE-0001")).firstMatch
        XCTAssertTrue(reference.waitForNonExistence(timeout: 8))
        XCTAssertTrue(app.buttons["恢复购买"].isHittable)
        XCTAssertFalse(app.buttons["订阅待核实"].exists)
        capture("status-completed")
    }
    func testStatusIsOnlyAvailableForAnOutstandingPurchase() {
        let app = XCUIApplication()
        app.launchArguments = ["--english", "--empty-history"]
        app.launch()
        XCTAssertTrue(app.buttons["Restore Purchases"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Refresh purchase status"].exists)
        app.terminate()
        app.launchArguments += ["--processing-case"]
        app.launch()
        let status = app.scrollViews.buttons["Refresh purchase status"]
        XCTAssertTrue(status.waitForExistence(timeout: 8))
        XCTAssertTrue(status.isHittable)
        XCTAssertTrue(app.buttons["Restore Purchases"].isHittable)
    }
    func testActiveRestoreReportsCurrentMembershipWithUnresolvedHistory() {
        let app = XCUIApplication()
        app.launchArguments = ["--english", "--current-standard", "--support", "--restore-active"]
        app.launch()
        let restore = app.buttons["Restore Purchases"]
        XCTAssertTrue(restore.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Refresh purchase status"].isHittable)
        restore.tap()
        XCTAssertTrue(app.staticTexts["Your Apple subscription is active. An earlier purchase still needs review."].waitForExistence(timeout: 10))
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Earlier purchase needs review"].isHittable)
        XCTAssertFalse(app.buttons["Refresh purchase status"].isHittable)
    }
    func testLargeTextCompactSupportRemainsScrollable() {
        let app = XCUIApplication(); app.launchArguments = ["--support", "--large", "--compact", "--english"]; app.launch()
        let history = app.buttons["Earlier purchase needs review"]
        XCTAssertTrue(history.waitForExistence(timeout: 8))
        history.tap()
        let reference = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "SUPPORT-EXAMPLE-0001")).firstMatch
        XCTAssertTrue(reference.waitForExistence(timeout: 8))
        let copy = app.buttons["Copy Support Reference"]
        let scroll = app.scrollViews.firstMatch
        for (name, element) in [("reference", reference), ("copy", copy), ("status", app.buttons["Refresh purchase status"]),
                                ("restore", app.buttons["Restore Purchases"])] {
            for _ in 0..<35 {
                if element.isHittable && scroll.frame.insetBy(dx: 0, dy: 8).contains(element.frame) { break }
                let endY = element.frame.minY < scroll.frame.minY + 8 ? 0.75 : 0.45
                scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.6))
                    .press(forDuration: 0.1, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: endY)))
            }
            XCTAssertTrue(element.isHittable)
            XCTAssertTrue(scroll.frame.contains(element.frame))
            capture("support-large-compact-english-" + name)
            if name == "copy" {
                copy.tap()
                XCTAssertTrue(app.buttons["Copied"].waitForExistence(timeout: 3))
            }
        }
    }
}
