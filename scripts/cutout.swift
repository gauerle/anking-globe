// Cuts each member photo out of its background as a head-and-shoulders bust (macOS Vision, on device).
// usage: swift cutout.swift <photos dir> <output dir>
import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import Vision

let args = CommandLine.arguments
let inDir = URL(fileURLWithPath: args[1])
let outDir = URL(fileURLWithPath: args[2])
try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

let context = CIContext()
let size = CGSize(width: 368, height: 320)

for file in try FileManager.default.contentsOfDirectory(at: inDir, includingPropertiesForKeys: nil) {
  guard var image = CIImage(contentsOf: file, options: [.applyOrientationProperty: true]) else { continue }
  let longest = max(image.extent.width, image.extent.height)
  if longest > 1600 {
    image = image.transformed(by: CGAffineTransform(scaleX: 1600 / longest, y: 1600 / longest))
  }
  image = image.transformed(by: CGAffineTransform(translationX: -image.extent.minX, y: -image.extent.minY))
  let extent = image.extent

  let faces = VNDetectFaceRectanglesRequest()
  let person = VNGeneratePersonSegmentationRequest()
  person.qualityLevel = .accurate
  person.outputPixelFormat = kCVPixelFormatType_OneComponent8
  try VNImageRequestHandler(ciImage: image).perform([faces, person])

  let name = file.deletingPathExtension().lastPathComponent
  let face = faces.results?.max(by: { $0.boundingBox.width < $1.boundingBox.width })

  // A drawing has no person to find, so its main subject is lifted instead
  var mask: CIImage
  var subject: CGRect? = nil
  if face == nil {
    let lift = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(ciImage: image)
    try handler.perform([lift])
    guard let found = lift.results?.first else { print("no subject:", name); continue }
    mask = CIImage(cvPixelBuffer: try found.generateScaledMaskForImage(forInstances: found.allInstances, from: handler))
    subject = extent
  } else {
    guard let buffer = person.results?.first?.pixelBuffer else { print("no person:", name); continue }
    mask = CIImage(cvPixelBuffer: buffer)
  }
  mask = mask.transformed(by: CGAffineTransform(scaleX: extent.width / mask.extent.width, y: extent.height / mask.extent.height))

  let blend = CIFilter.blendWithMask()
  blend.inputImage = image
  blend.backgroundImage = CIImage.empty()
  blend.maskImage = mask
  var bust = blend.outputImage!

  // Frame the bust from the face: hair above, shoulders below
  var crop = CGRect(x: 0, y: extent.height - extent.width * size.height / size.width, width: extent.width, height: extent.width * size.height / size.width)
  if let face {
    let box = VNImageRectForNormalizedRect(face.boundingBox, Int(extent.width), Int(extent.height))
    let width = box.width * 2.9
    let height = width * size.height / size.width
    crop = CGRect(x: box.midX - width / 2, y: box.maxY + box.height * 0.6 - height, width: width, height: height)
  } else if let subject {
    // Top-centre of the picture, where a portrait keeps the head
    let width = subject.width * 0.62
    let height = width * size.height / size.width
    crop = CGRect(x: subject.midX - width / 2 + subject.width * 0.03, y: subject.maxY - subject.height * 0.16 - height, width: width, height: height)
  }

  let kept = crop.intersection(extent)
  let scale = size.width / crop.width
  bust = bust.cropped(to: kept)
    .transformed(by: CGAffineTransform(translationX: -crop.minX, y: -kept.minY))
    .transformed(by: CGAffineTransform(scaleX: scale, y: scale))

  let frame = CGRect(origin: .zero, size: size)
  guard let cg = context.createCGImage(bust.cropped(to: frame), from: frame) else { continue }
  let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])!
  try png.write(to: outDir.appendingPathComponent(name + ".png"))
}
