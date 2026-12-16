import AppKit
import PDFKit
import Vision

/// `Kioku --extract-text ARCHIVO pdf|image`: saca el texto de un PDF o de una imagen en este Mac (PDFKit y reconocimiento de
/// texto de Vision) y lo escribe en JSON. Lo usa el daemon para lo que le pasas a Kio; corre en un proceso aparte.
enum TextExtractor {
    private static let maxPages = 300
    /// Páginas escaneadas que se reconocen como mucho: es trabajo lento.
    private static let maxScanned = 25
    private static let maxChars = 2_000_000

    private struct Output: Encodable { var text: String; var image: String? }
    struct Failure: Error { let code: Int32 }

    static func run(_ file: URL, kind: String) throws -> Data {
        let out = kind == "pdf" ? Output(text: try pdf(file)) : try image(file)
        return try JSONEncoder().encode(out)
    }

    private static func pdf(_ file: URL) throws -> String {
        guard let doc = PDFDocument(url: file) else { throw Failure(code: 2) }
        if doc.isLocked && !doc.unlock(withPassword: "") { throw Failure(code: 3) }
        var parts: [String] = []
        var total = 0, scanned = 0
        for i in 0..<min(doc.pageCount, maxPages) {
            autoreleasepool {
                guard let page = doc.page(at: i) else { return }
                var text = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                // Página sin texto: es una imagen escaneada.
                if text.count < 10 && scanned < maxScanned {
                    scanned += 1
                    let box = page.bounds(for: .mediaBox)
                    let scale = min(3, 2400 / max(box.width, box.height, 1))
                    let thumb = page.thumbnail(of: CGSize(width: box.width * scale, height: box.height * scale), for: .mediaBox)
                    if let cg = thumb.cgImage(forProposedRect: nil, context: nil, hints: nil) { text = recognize(cg) }
                }
                if !text.isEmpty { parts.append("[Página \(i + 1)]\n\(text)"); total += text.count }
            }
            if total > maxChars { break }
        }
        return parts.joined(separator: "\n\n")
    }

    private static func image(_ file: URL) throws -> Output {
        // Reducida al abrirla y sin metadatos (la ubicación de una foto no sale de aquí).
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 2400]
        guard let src = CGImageSourceCreateWithURL(file as CFURL, nil), let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, options as CFDictionary) else { throw Failure(code: 2) }
        // Sobre blanco: en una imagen con fondo transparente, el texto oscuro quedaría sobre negro.
        guard let flat = flatten(cg, maxSide: 2400), let small = flatten(flat, maxSide: 1568) else { throw Failure(code: 2) }
        let jpeg = NSBitmapImageRep(cgImage: small).representation(using: .jpeg, properties: [.compressionFactor: 0.8])
        return Output(text: recognize(flat), image: jpeg?.base64EncodedString())
    }

    private static func flatten(_ cg: CGImage, maxSide: CGFloat) -> CGImage? {
        let scale = min(1, maxSide / CGFloat(max(cg.width, cg.height)))
        let w = max(1, Int(CGFloat(cg.width) * scale)), h = max(1, Int(CGFloat(cg.height) * scale))
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.setFillColor(.white)
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.interpolationQuality = .high
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()
    }

    private static func recognize(_ cg: CGImage) -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.automaticallyDetectsLanguage = true
        request.recognitionLanguages = ["es-ES", "en-US"]
        try? VNImageRequestHandler(cgImage: cg).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }
}
