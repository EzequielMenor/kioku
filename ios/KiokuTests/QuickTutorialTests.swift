import XCTest
@testable import Kioku

@MainActor
final class QuickTutorialTests: XCTestCase {
    private func advanceToKio(_ model: QuickTutorialModel) {
        XCTAssertEqual(model.step, .capture)
        model.saveCapture()
        XCTAssertEqual(model.step, .inbox)
        model.convertToTask()
        XCTAssertEqual(model.step, .task)
        model.continueToKio()
        XCTAssertEqual(model.step, .kio)
    }

    func testFullWalkthrough() {
        let model = QuickTutorialModel()
        XCTAssertEqual(model.step, .capture)
        XCTAssertEqual(model.captureText, "Mandar el presupuesto el viernes")
        XCTAssertTrue(model.canSave)

        model.captureText = "Mandar el presupuesto"
        model.saveCapture()
        XCTAssertEqual(model.step, .inbox)
        XCTAssertEqual(model.trimmedCapture, "Mandar el presupuesto")

        model.convertToTask()
        XCTAssertEqual(model.step, .task)
        XCTAssertFalse(model.taskDone)
        model.toggleTask()
        XCTAssertTrue(model.taskDone)
        model.toggleTask()
        XCTAssertFalse(model.taskDone)
        model.toggleTask()
        XCTAssertTrue(model.taskDone)

        model.continueToKio()
        XCTAssertEqual(model.step, .kio)
        XCTAssertEqual(model.proposal, .pending)
        model.applyProposal()
        XCTAssertEqual(model.proposal, .applied)

        model.finish()
        XCTAssertEqual(model.step, .done)
    }

    func testCaptureCannotBeSavedEmptyOrTooLong() {
        let model = QuickTutorialModel()
        model.captureText = "  \n\t "
        XCTAssertFalse(model.canSave)
        model.saveCapture()
        XCTAssertEqual(model.step, .capture)

        model.captureText = String(repeating: "a", count: OutboxModel.maxCaptureLength)
        XCTAssertTrue(model.canSave)
        model.captureText = String(repeating: "a", count: OutboxModel.maxCaptureLength + 1)
        XCTAssertFalse(model.canSave)
        model.saveCapture()
        XCTAssertEqual(model.step, .capture)

        model.captureText = "  " + String(repeating: "b", count: OutboxModel.maxCaptureLength) + "  "
        XCTAssertTrue(model.canSave)
        model.saveCapture()
        XCTAssertEqual(model.step, .inbox)
    }

    func testActionsOutsideTheirStepDoNothing() {
        let model = QuickTutorialModel()
        model.convertToTask()
        model.toggleTask()
        model.continueToKio()
        model.applyProposal()
        model.discardProposal()
        model.undoProposal()
        model.finish()
        XCTAssertEqual(model.step, .capture)
        XCTAssertFalse(model.taskDone)
        XCTAssertEqual(model.proposal, .pending)

        model.saveCapture()
        XCTAssertEqual(model.step, .inbox)
        model.saveCapture()
        model.toggleTask()
        model.continueToKio()
        model.applyProposal()
        model.discardProposal()
        model.undoProposal()
        model.finish()
        XCTAssertEqual(model.step, .inbox)
        XCTAssertFalse(model.taskDone)
        XCTAssertEqual(model.proposal, .pending)

        model.convertToTask()
        XCTAssertEqual(model.step, .task)
        model.saveCapture()
        model.applyProposal()
        model.discardProposal()
        model.undoProposal()
        model.finish()
        XCTAssertEqual(model.step, .task)
        model.toggleTask()
        XCTAssertTrue(model.taskDone)

        model.continueToKio()
        XCTAssertEqual(model.step, .kio)
        model.saveCapture()
        model.convertToTask()
        model.toggleTask()
        XCTAssertEqual(model.step, .kio)
        XCTAssertTrue(model.taskDone)

        model.finish()
        XCTAssertEqual(model.step, .done)
        model.saveCapture()
        model.convertToTask()
        model.toggleTask()
        model.continueToKio()
        model.applyProposal()
        model.discardProposal()
        model.undoProposal()
        model.finish()
        XCTAssertEqual(model.step, .done)
        XCTAssertTrue(model.taskDone)
        XCTAssertEqual(model.proposal, .pending)
    }

    func testProposalApplyUndoAndDiscard() {
        let model = QuickTutorialModel()
        advanceToKio(model)
        XCTAssertEqual(model.proposal, .pending)
        model.undoProposal()
        XCTAssertEqual(model.proposal, .pending)

        model.applyProposal()
        XCTAssertEqual(model.proposal, .applied)
        model.applyProposal()
        XCTAssertEqual(model.proposal, .applied)
        model.discardProposal()
        XCTAssertEqual(model.proposal, .applied)

        model.undoProposal()
        XCTAssertEqual(model.proposal, .pending)
        model.discardProposal()
        XCTAssertEqual(model.proposal, .discarded)
        model.discardProposal()
        XCTAssertEqual(model.proposal, .discarded)
        model.applyProposal()
        XCTAssertEqual(model.proposal, .discarded)

        model.undoProposal()
        XCTAssertEqual(model.proposal, .pending)
    }

    func testANewModelKeepsNothingFromThePreviousOne() {
        let first = QuickTutorialModel()
        first.captureText = "Otra cosa"
        first.saveCapture()
        first.convertToTask()
        first.toggleTask()
        first.continueToKio()
        first.applyProposal()
        first.finish()
        XCTAssertEqual(first.step, .done)

        let second = QuickTutorialModel()
        XCTAssertEqual(second.step, .capture)
        XCTAssertEqual(second.captureText, "Mandar el presupuesto el viernes")
        XCTAssertFalse(second.taskDone)
        XCTAssertEqual(second.proposal, .pending)
    }

    func testWaitlistLinkRejectsInvalidURLs() {
        let invalid = [
            "",
            "   ",
            "http://ejemplo.sibforms.com/serve/FICTICIO_123",
            "https://sibforms.com.ejemplo.com/serve/x",
            "https://ejemplo.com/a.sibforms.com/serve/x",
            "https://ejemplo.sibforms.com/serve/FICTICIO_123?email=",
            "https://ejemplo.sibforms.com/serve/FICTICIO_123#arriba",
            "https://usuario@ejemplo.sibforms.com/serve/FICTICIO_123",
            "https://ejemplo.sibforms.com:443/serve/FICTICIO_123",
            "https://ejemplo.sibforms.com/serve/",
            "https://ejemplo.sibforms.com/serve/FICTICIO 123",
            "https://EJEMPLO.sibforms.com/serve/FICTICIO_123",
        ]
        for raw in invalid {
            XCTAssertNil(WaitlistLink.valid(raw), raw)
        }
    }

    func testWaitlistLinkAcceptsAnExactSibformsServeURL() {
        let expected = "https://ejemplo.sibforms.com/serve/FICTICIO_123"
        let url = WaitlistLink.valid("  \(expected)  ")
        XCTAssertEqual(url?.absoluteString, expected)
        XCTAssertEqual(WaitlistLink.valid(expected), URL(string: expected))
        XCTAssertNil(WaitlistLink.valid(expected + "/"))
    }

    func testWaitlistLinkRawIsEmptyOrValid() {
        XCTAssertTrue(WaitlistLink.raw.isEmpty || WaitlistLink.valid(WaitlistLink.raw) != nil)
        XCTAssertEqual(WaitlistLink.url, WaitlistLink.valid(WaitlistLink.raw))
    }

    func testTutorialOfferOnlyShowsCardWhenUndecidedAndQuiet() {
        XCTAssertTrue(TutorialOffer.showsCard(decided: false, hasNotice: false))
        XCTAssertFalse(TutorialOffer.showsCard(decided: true, hasNotice: false))
        XCTAssertFalse(TutorialOffer.showsCard(decided: false, hasNotice: true))
        XCTAssertFalse(TutorialOffer.showsCard(decided: true, hasNotice: true))
        XCTAssertEqual(TutorialOffer.decidedKey, "tutorial.decided")
    }

    func testDecidedKeyPersistsBetweenDefaultsInstances() {
        let suite = "kioku-tutorial-\(UUID().uuidString)"
        let first = UserDefaults(suiteName: suite)!
        first.removePersistentDomain(forName: suite)

        first.set(true, forKey: TutorialOffer.decidedKey)
        first.synchronize()

        let second = UserDefaults(suiteName: suite)!
        defer {
            first.removePersistentDomain(forName: suite)
            second.removePersistentDomain(forName: suite)
        }
        XCTAssertTrue(second.bool(forKey: TutorialOffer.decidedKey))
    }
}
