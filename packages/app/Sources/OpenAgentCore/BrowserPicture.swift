import Foundation

/// What the test browser of a run shows at one moment.
public struct BrowserPicture: Sendable, Equatable {
    public var view: BrowserView
    /// The newest JPEG image. Missing before the first one.
    public var image: Data?
    /// Goes up with each new image.
    public var number: Int
}

/// Collects data until whole pictures are complete, in the format that `BrowserView` in
/// `packages/protocol` describes.
struct PictureBuffer {
    private var rest = Data()
    private var image: Data?
    private var number = 0

    mutating func append(_ data: Data) throws -> [BrowserPicture] {
        rest.append(data)
        var pictures: [BrowserPicture] = []
        while rest.count >= 8 {
            let viewLength = length(at: 0)
            let imageLength = length(at: 4)
            guard rest.count >= 8 + viewLength + imageLength else { break }
            let message = rest.dropFirst(8)
            let view = try JSONDecoder.engine.decode(
                BrowserView.self,
                from: message.prefix(viewLength)
            )
            if imageLength > 0 {
                image = Data(message.dropFirst(viewLength).prefix(imageLength))
                number += 1
            }
            pictures.append(BrowserPicture(view: view, image: image, number: number))
            rest = Data(message.dropFirst(viewLength + imageLength))
        }
        return pictures
    }

    private func length(at offset: Int) -> Int {
        rest.dropFirst(offset).prefix(4).reduce(0) { $0 << 8 | Int($1) }
    }
}
