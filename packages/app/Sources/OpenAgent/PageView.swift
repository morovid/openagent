import AppKit
import OpenAgentCore
import SwiftUI

/// The picture of the page. While the user is in control, it passes on what they do in it.
struct PageView: NSViewRepresentable {
    let picture: BrowserPicture
    let send: (BrowserInput) -> Void

    func makeNSView(context: Context) -> PageNSView {
        PageNSView()
    }

    func updateNSView(_ view: PageNSView, context: Context) {
        view.send = send
        view.show(picture)
    }
}

final class PageNSView: NSView {
    var send: (BrowserInput) -> Void = { _ in }
    private var shown: BrowserPicture?
    private var isDecoding = false
    private var markedText = ""

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.contentsGravity = .resize
        layer?.minificationFilter = .trilinear
        addTrackingArea(
            NSTrackingArea(
                rect: .zero,
                options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect],
                owner: self
            )
        )
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
        setAccessibilityLabel("Page in the test browser")
    }

    required init?(coder: NSCoder) { nil }

    private var isTakenOver: Bool { shown?.view.takenOver ?? false }

    func show(_ picture: BrowserPicture) {
        let before = shown
        shown = picture
        if picture.number != before?.number { draw() }
        let wasTakenOver = before?.view.takenOver ?? false
        if picture.view.takenOver != wasTakenOver {
            // Not during an update of the views.
            DispatchQueue.main.async { [self] in
                if isTakenOver {
                    window?.makeFirstResponder(self)
                } else if window?.firstResponder === self {
                    window?.makeFirstResponder(nil)
                }
            }
        }
        if let choices = picture.view.choices, choices != before?.view.choices {
            DispatchQueue.main.async { [self] in offer(choices) }
        }
    }

    /// Decodes in the background. Pictures that arrive in the meantime are skipped, but the last.
    private func draw() {
        guard !isDecoding, let picture = shown, let data = picture.image else { return }
        isDecoding = true
        Task {
            let image = await decode(data)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer?.contents = image
            CATransaction.commit()
            isDecoding = false
            if shown?.number != picture.number { draw() }
        }
    }

    // MARK: Pointer

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { isTakenOver }

    /// From this view's size to the page's.
    private func position(_ event: NSEvent) -> (x: Double, y: Double) {
        let point = convert(event.locationInWindow, from: nil)
        guard let page = shown?.view, bounds.width > 0, bounds.height > 0 else { return (0, 0) }
        return (
            point.x / bounds.width * Double(page.width),
            point.y / bounds.height * Double(page.height)
        )
    }

    private func move(_ event: NSEvent) {
        guard isTakenOver else { return }
        let (x, y) = position(event)
        send(.move(.init(x: x, y: y)))
    }

    private func press(_ event: NSEvent, _ button: PointerButton, down: Bool) {
        guard isTakenOver else { return }
        if down { window?.makeFirstResponder(self) }
        let (x, y) = position(event)
        let clicks = max(1, event.clickCount)
        let modifiers = event.pageModifiers
        send(
            down
                ? .down(.init(x: x, y: y, button: button, clicks: clicks, modifiers: modifiers))
                : .up(.init(x: x, y: y, button: button, clicks: clicks, modifiers: modifiers))
        )
    }

    override func mouseMoved(with event: NSEvent) { move(event) }
    override func mouseDragged(with event: NSEvent) { move(event) }
    override func rightMouseDragged(with event: NSEvent) { move(event) }
    override func otherMouseDragged(with event: NSEvent) { move(event) }
    override func mouseDown(with event: NSEvent) { press(event, .left, down: true) }
    override func mouseUp(with event: NSEvent) { press(event, .left, down: false) }
    override func rightMouseDown(with event: NSEvent) { press(event, .right, down: true) }
    override func rightMouseUp(with event: NSEvent) { press(event, .right, down: false) }
    override func otherMouseDown(with event: NSEvent) { press(event, .middle, down: true) }
    override func otherMouseUp(with event: NSEvent) { press(event, .middle, down: false) }

    override func scrollWheel(with event: NSEvent) {
        guard isTakenOver else { return super.scrollWheel(with: event) }
        let (x, y) = position(event)
        // A mouse wheel counts lines, a trackpad points.
        let unit = event.hasPreciseScrollingDeltas ? 1.0 : 40
        let byX = -event.scrollingDeltaX * unit
        let byY = -event.scrollingDeltaY * unit
        if byX != 0 || byY != 0 { send(.scroll(.init(x: x, y: y, byX: byX, byY: byY))) }
    }

    // MARK: Lists

    private func offer(_ choices: BrowserChoices) {
        guard let page = shown?.view, page.choices == choices else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        var picked: Int?
        for (index, option) in choices.options.enumerated() {
            let item = ChoiceItem(title: option.label) { picked = index }
            item.isEnabled = option.enabled
            item.state = index == choices.selected ? .on : .off
            menu.addItem(item)
        }
        let scale = bounds.width / Double(page.width)
        menu.minimumWidth = choices.width * scale
        menu.popUp(
            positioning: nil,
            at: NSPoint(x: choices.x * scale, y: (choices.y + choices.height) * scale),
            in: self
        )
        // The menu tells its item only after it has closed.
        DispatchQueue.main.async { [self] in send(.choose(.init(index: picked))) }
    }

    // MARK: Keyboard

    /// Shortcuts that the page gets and not the app. Others, such as ⌘Q, stay with the app.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard isTakenOver, window?.firstResponder === self,
            event.modifierFlags.contains(.command),
            let key = event.charactersIgnoringModifiers?.lowercased()
        else { return super.performKeyEquivalent(with: event) }
        if key == "v" {
            if let text = NSPasteboard.general.string(forType: .string), !text.isEmpty {
                send(.text(.init(text: text)))
            }
            return true
        }
        guard specialKeys[event.keyCode] != nil || "abcikuxz".contains(key) else {
            return super.performKeyEquivalent(with: event)
        }
        keyDown(with: event)
        return true
    }

    override func keyDown(with event: NSEvent) {
        guard isTakenOver else { return super.keyDown(with: event) }
        let modifiers = event.pageModifiers
        if markedText.isEmpty, let key = specialKeys[event.keyCode] {
            send(.key(.init(key: key, modifiers: modifiers)))
        } else if modifiers.contains(.meta) || modifiers.contains(.control) {
            guard let key = event.charactersIgnoringModifiers?.lowercased() else { return }
            send(.key(.init(key: key, modifiers: modifiers)))
        } else {
            // Puts together what several keys write, such as ´ and e.
            inputContext?.handleEvent(event)
        }
    }
}

extension PageNSView: @preconcurrency NSTextInputClient {
    func insertText(_ string: Any, replacementRange: NSRange) {
        markedText = ""
        let text = (string as? NSAttributedString)?.string ?? string as? String ?? ""
        if !text.isEmpty { send(.text(.init(text: text))) }
    }

    func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        markedText = (string as? NSAttributedString)?.string ?? string as? String ?? ""
    }

    func unmarkText() { markedText = "" }
    func hasMarkedText() -> Bool { !markedText.isEmpty }
    func markedRange() -> NSRange {
        markedText.isEmpty
            ? NSRange(location: NSNotFound, length: 0)
            : NSRange(location: 0, length: markedText.utf16.count)
    }
    func selectedRange() -> NSRange { NSRange(location: NSNotFound, length: 0) }
    func validAttributesForMarkedText() -> [NSAttributedString.Key] { [] }
    func attributedSubstring(
        forProposedRange range: NSRange,
        actualRange: NSRangePointer?
    ) -> NSAttributedString? { nil }
    func characterIndex(for point: NSPoint) -> Int { 0 }
    func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
        window?.convertToScreen(convert(bounds, to: nil)) ?? .zero
    }
    /// Without this, keys that write nothing would beep.
    override func doCommand(by selector: Selector) {}
}

private final class ChoiceItem: NSMenuItem {
    private let pick: () -> Void

    init(title: String, pick: @escaping () -> Void) {
        self.pick = pick
        super.init(title: title, action: #selector(choose), keyEquivalent: "")
        target = self
    }

    required init(coder: NSCoder) { fatalError("Not used") }

    @objc private func choose() { pick() }
}

extension NSEvent {
    fileprivate var pageModifiers: [ModifierKey] {
        let keys: [(NSEvent.ModifierFlags, ModifierKey)] = [
            (.option, .alt), (.control, .control), (.command, .meta), (.shift, .shift),
        ]
        return keys.filter { modifierFlags.contains($0.0) }.map(\.1)
    }
}

/// Keys that write no text, by their place on the keyboard.
private let specialKeys: [UInt16: String] = [
    36: "Enter", 76: "Enter", 48: "Tab", 51: "Backspace", 117: "Delete", 53: "Escape",
    123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp",
    115: "Home", 119: "End", 116: "PageUp", 121: "PageDown",
    122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6",
    98: "F7", 100: "F8", 101: "F9", 109: "F10", 103: "F11", 111: "F12",
]

@concurrent
private func decode(_ data: Data) async -> CGImage? {
    let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
    return CGImageSourceCreateWithData(data as CFData, nil)
        .flatMap { CGImageSourceCreateImageAtIndex($0, 0, options) }
}
