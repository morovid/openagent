import OpenAgentCore
import SwiftUI

/// The run's test browser: a live picture that the user can take over.
struct BrowserPane: View {
    let run: Run
    let browser: TestBrowser
    @State private var address = ""
    @FocusState private var isEditingAddress: Bool

    private var isTakenOver: Bool { browser.view?.takenOver ?? false }

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            Divider()
            if let problem = browser.problem {
                Label(problem, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .lineLimit(4)
                    .textSelection(.enabled)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.orange.opacity(0.12))
            }
            page
        }
        .onChange(of: browser.view?.url ?? "", initial: true) { _, url in
            if !isEditingAddress { address = url == "about:blank" ? "" : url }
        }
        .modifier(PageMessage(browser: browser))
    }

    private var toolbar: some View {
        HStack(spacing: 8) {
            if run.browser != nil {
                Group {
                    button("Back", "chevron.left") { browser.send(.back) }
                    button("Forward", "chevron.right") { browser.send(.forward) }
                    button("Reload", "arrow.clockwise") { browser.send(.reload) }
                }
                .disabled(!isTakenOver)
            }
            TextField("Address", text: $address, prompt: Text("localhost:3000"))
                .textFieldStyle(.roundedBorder)
                .focused($isEditingAddress)
                .onSubmit {
                    isEditingAddress = false
                    Task { await browser.open(address) }
                }
                .disabled(browser.isOpening)
            if run.browser != nil {
                button("Save a screenshot with the run", "camera") {
                    Task { await browser.takeScreenshot() }
                }
                Toggle(
                    "Take Over",
                    isOn: Binding(
                        get: { isTakenOver },
                        set: { takenOver in Task { await browser.takeOver(takenOver) } }
                    )
                )
                .toggleStyle(.button)
                .tint(.orange)
                .help("Use the page yourself. Scripts and agents wait until you hand it back.")
                .disabled(browser.view == nil)
                button("Close the browser", "xmark") { Task { await browser.close() } }
            }
        }
        .padding(8)
    }

    private func button(
        _ title: String,
        _ symbol: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(title, systemImage: symbol, action: action)
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .help(title)
    }

    @ViewBuilder private var page: some View {
        if let picture = browser.picture, picture.image != nil {
            PageView(picture: picture, send: browser.send)
                .aspectRatio(
                    CGFloat(picture.view.width) / CGFloat(picture.view.height),
                    contentMode: .fit
                )
                .border(isTakenOver ? Color.orange : .clear, width: 2)
                .overlay(alignment: .topTrailing) {
                    if picture.view.loading || browser.isOpening {
                        ProgressView().controlSize(.small).padding(8)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(.quaternary)
        } else if browser.isOpening {
            ContentUnavailableView {
                ProgressView()
            } description: {
                Text("Starting the browser. The first time, it is downloaded.")
            }
        } else if run.browser != nil {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ContentUnavailableView(
                "No browser open",
                systemImage: "globe",
                description: Text("Enter the address of a page to test.")
            )
        }
    }
}

/// Shows a message of the page, such as "Delete this note?", and returns the answer.
private struct PageMessage: ViewModifier {
    let browser: TestBrowser
    @State private var text = ""

    func body(content: Content) -> some View {
        let dialog = browser.view?.dialog
        content
            .alert(
                "The page says",
                // The engine takes it away once it is answered.
                isPresented: Binding(get: { dialog != nil }, set: { _ in }),
                presenting: dialog
            ) { dialog in
                if dialog.kind == .prompt { TextField("Answer", text: $text) }
                Button("OK") {
                    let answer = dialog.kind == .prompt ? text : nil
                    browser.send(.dialog(.init(accept: true, text: answer)))
                }
                if dialog.kind != .alert {
                    Button("Cancel", role: .cancel) {
                        browser.send(.dialog(.init(accept: false)))
                    }
                }
            } message: { dialog in
                Text(dialog.message)
            }
            .onChange(of: dialog) { text = dialog?.defaultText ?? "" }
    }
}
