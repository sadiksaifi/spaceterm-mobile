import Metal
import UIKit
import os

/**
 * A held control, drawn as a lens of clear glass over the capsule it is on. It shows the names
 * and symbols under it sharp and larger. Its rim looks past its own edge, so they bend and split
 * into colors there, and where it stands past the capsule the rim shows what lies around the
 * capsule.
 *
 * The system's glass blurs what is under it and cannot magnify it, and glass over glass shows
 * nothing under it, so the lens is drawn here. It draws over the capsule and does not see it: the
 * names and symbols are drawn again for it, and where the rim looks past the capsule it paints
 * over the capsule's own glass.
 */
public final class Lens: UIView {
  /** What the lens shows in one frame, in this view's points. */
  public struct Look {
    /** The lens and the capsule it is over. */
    public var frame: CGRect
    public var capsule: CGRect
    /** How much larger the lens shows the names. */
    public var zoom: CGFloat
    /** How far the lens is lifted, from 0 to 1: how much its rim bends. */
    public var lift: CGFloat
    /** How much of the glass shows, from 0 to 1. The names do not fade with it. */
    public var glass: CGFloat
    /** The names and symbols on the capsule. */
    public var names: [Name]

    public init(
      frame: CGRect, capsule: CGRect, zoom: CGFloat, lift: CGFloat, glass: CGFloat, names: [Name]
    ) {
      self.frame = frame
      self.capsule = capsule
      self.zoom = zoom
      self.lift = lift
      self.glass = glass
      self.names = names
    }
  }

  /** A name or a symbol, where it is, and how much of it shows, from 0 to 1. */
  public struct Name {
    public enum Ink {
      case label(UILabel)
      case image(UIImage)
    }

    public var ink: Ink
    public var frame: CGRect
    public var alpha: CGFloat

    public init(_ ink: Ink, frame: CGRect, alpha: CGFloat) {
      self.ink = ink
      self.frame = frame
      self.alpha = alpha
    }
  }

  /** How far past what it is over the lens can draw. */
  public static let margin: CGFloat = 16
  /** The farthest past its edge the lens shows a name from, in points. */
  private static let reach: CGFloat = 16

  /** Asked each frame while the lens shows. */
  public var look: () -> Look? = { nil }
  /** Whether the lens can draw. Until then the control keeps its highlight. */
  public var ready: Bool { pipeline != nil }

  private let device = MTLCreateSystemDefaultDevice()
  private let queue: MTLCommandQueue?
  private var pipeline: MTLRenderPipelineState?
  /** The names as drawn, four bytes a pixel. The lens reads only how much of each pixel a name
   * covers. A symbol in a name draws wrong with no colors. */
  private var ink: [UInt8] = []
  /** The textures the names are copied to, and the one that has them as last drawn. More than
   * one, so no texture is written to while a frame that reads it is still being drawn. */
  private var sheets: [MTLTexture] = []
  private var current = 0
  /** How many frames still being drawn read each of `sheets`. */
  private var reading = OSAllocatedUnfairLock(initialState: [Int]())
  /** The names `sheets[current]` has, and the frame last shown. A frame like the last is not
   * drawn again, and names like the last are not copied again. */
  private var inked: [Mark]?
  private var shown: Frame?
  private var link: CADisplayLink?

  /** A name as drawn. */
  private struct Mark: Equatable {
    enum Content: Equatable {
      case text(NSAttributedString?)
      case image(ObjectIdentifier)
    }

    var content: Content
    var frame: CGRect
    var alpha: CGFloat
  }

  /** All that a frame's pixels come from. */
  private struct Frame: Equatable {
    var wide: Int
    var high: Int
    var values: Values?
    var marks: [Mark]
  }

  override public class var layerClass: AnyClass { CAMetalLayer.self }

  override public init(frame: CGRect) {
    queue = device?.makeCommandQueue()
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isHidden = true
    isOpaque = false
    guard let device, let layer = layer as? CAMetalLayer else { return }
    layer.device = device
    layer.pixelFormat = .bgra8Unorm
    layer.isOpaque = false
    // Each frame shows with the changes UIKit makes in the same turn.
    layer.presentsWithTransaction = true
    // Compiled off the main thread, so the first lift does not wait for it.
    device.makeLibrary(source: Self.shader, options: nil) { [weak self] library, _ in
      guard let library else { return }
      let descriptor = MTLRenderPipelineDescriptor()
      descriptor.vertexFunction = library.makeFunction(name: "corner")
      descriptor.fragmentFunction = library.makeFunction(name: "lens")
      descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
      let pipeline = try? device.makeRenderPipelineState(descriptor: descriptor)
      DispatchQueue.main.async { self?.pipeline = pipeline }
    }
  }

  @available(*, unavailable)
  public required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /**
   * Draws the lens each frame until `stop()`, from the next frame on: by then the springs that
   * start with it are under way, and `look` can read where they have its parts.
   */
  public func start() {
    guard ready, link == nil else { return }
    let link = CADisplayLink(target: self, selector: #selector(paint))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  public func stop() {
    link?.invalidate()
    link = nil
    isHidden = true
    shown = nil
  }

  override public func willMove(toWindow next: UIWindow?) {
    super.willMove(toWindow: next)
    if next == nil { stop() }
  }

  @objc private func paint() {
    guard let device, let queue, let pipeline, let layer = layer as? CAMetalLayer,
      let scale = window?.screen.scale
    else { return }
    let wide = Int((bounds.width * scale).rounded())
    let high = Int((bounds.height * scale).rounded())
    guard wide > 0, high > 0 else { return }
    let size = CGSize(width: wide, height: high)
    if layer.contentsScale != scale { layer.contentsScale = scale }
    if layer.drawableSize != size { layer.drawableSize = size }
    if sheets.first?.width != wide || sheets.first?.height != high {
      let descriptor = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: .rgba8Unorm, width: wide, height: high, mipmapped: false)
      sheets = (0..<3).compactMap { _ in device.makeTexture(descriptor: descriptor) }
      // A new count: frames still being drawn count down the one their textures had.
      reading = OSAllocatedUnfairLock(initialState: [Int](repeating: 0, count: sheets.count))
      current = 0
      inked = nil
      ink = [UInt8](repeating: 0, count: wide * high * 4)
    }
    guard !sheets.isEmpty else { return }
    var look = self.look()
    if let seen = look?.frame.insetBy(dx: -Self.reach, dy: -Self.reach) {
      // Only the names the lens can see are drawn.
      look?.names.removeAll { !$0.frame.intersects(seen) }
    }
    if let size = look?.frame.size, size.width <= 0 || size.height <= 0 { look = nil }
    var values: Values?
    var marks: [Mark] = []
    if let look {
      values = Values(
        center: Self.pixels(CGPoint(x: look.frame.midX, y: look.frame.midY), scale),
        half: Self.pixels(CGPoint(x: look.frame.width / 2, y: look.frame.height / 2), scale),
        capsuleCenter: Self.pixels(CGPoint(x: look.capsule.midX, y: look.capsule.midY), scale),
        capsuleHalf: Self.pixels(
          CGPoint(x: look.capsule.width / 2, y: look.capsule.height / 2), scale),
        size: SIMD2(Float(wide), Float(high)),
        zoom: Float(max(look.zoom, 0.5)),
        lift: Float(min(max(look.lift, 0), 1.5)),
        glass: Float(min(max(look.glass, 0), 1)),
        scale: Float(scale),
        dark: traitCollection.userInterfaceStyle == .dark ? 1 : 0)
      marks = look.names.map { name in
        let content: Mark.Content =
          switch name.ink {
          case .label(let label): .text(label.attributedText)
          case .image(let image): .image(ObjectIdentifier(image))
          }
        return Mark(content: content, frame: name.frame, alpha: name.alpha)
      }
    }
    // A lens that stays shows the frame it has.
    let frame = Frame(wide: wide, high: high, values: values, marks: marks)
    guard frame != shown else { return }
    if let look, marks != inked {
      // Into a texture no frame still being drawn reads. With none free, the next frame draws.
      let counts = reading.withLock { $0 }
      guard let free = sheets.indices.first(where: { counts[$0] == 0 }) else { return }
      write(look, scale: scale, to: sheets[free])
      current = free
      inked = marks
    }
    guard let drawable = layer.nextDrawable(), let buffer = queue.makeCommandBuffer() else {
      return
    }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = drawable.texture
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
    if var values {
      encoder.setRenderPipelineState(pipeline)
      encoder.setFragmentBytes(&values, length: MemoryLayout<Values>.stride, index: 0)
      encoder.setFragmentTexture(sheets[current], index: 0)
      encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
      let (reading, sheet) = (self.reading, current)
      reading.withLock { $0[sheet] += 1 }
      buffer.addCompletedHandler { _ in reading.withLock { $0[sheet] -= 1 } }
    }
    encoder.endEncoding()
    buffer.commit()
    buffer.waitUntilScheduled()
    drawable.present()
    shown = frame
    isHidden = false
  }

  /** Draws the look's names into the texture, each where it is. */
  private func write(_ look: Look, scale: CGFloat, to texture: MTLTexture) {
    let wide = texture.width
    let high = texture.height
    ink.withUnsafeMutableBytes { bytes in
      guard let base = bytes.baseAddress else { return }
      memset(base, 0, bytes.count)
      if let context = CGContext(
        data: base, width: wide, height: high, bitsPerComponent: 8, bytesPerRow: wide * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      {
        context.translateBy(x: 0, y: CGFloat(high))
        context.scaleBy(x: scale, y: -scale)
        UIGraphicsPushContext(context)
        for name in look.names {
          context.setAlpha(name.alpha)
          switch name.ink {
          case .label(let label): label.drawText(in: name.frame)
          case .image(let image): image.draw(in: name.frame)
          }
        }
        UIGraphicsPopContext()
      }
      texture.replace(
        region: MTLRegionMake2D(0, 0, wide, high), mipmapLevel: 0, withBytes: base,
        bytesPerRow: wide * 4)
    }
  }

  private static func pixels(_ point: CGPoint, _ scale: CGFloat) -> SIMD2<Float> {
    SIMD2(Float(point.x * scale), Float(point.y * scale))
  }

  /** The shader's `Look`, field for field. */
  private struct Values: Equatable {
    var center: SIMD2<Float>
    var half: SIMD2<Float>
    var capsuleCenter: SIMD2<Float>
    var capsuleHalf: SIMD2<Float>
    var size: SIMD2<Float>
    var zoom: Float
    var lift: Float
    var glass: Float
    var scale: Float
    var dark: Float
  }

  private static let shader = """
    #include <metal_stdlib>
    using namespace metal;

    struct Look {
      float2 center;
      float2 span;
      float2 capsuleCenter;
      float2 capsuleSpan;
      float2 size;
      float zoom;
      float lift;
      float glass;
      float scale;
      float dark;
    };

    struct Corner {
      float4 position [[position]];
    };

    // One triangle over the whole view.
    vertex Corner corner(uint id [[vertex_id]]) {
      float2 at = float2((id << 1) & 2, id & 2);
      Corner corner;
      corner.position = float4(at * 2.0 - 1.0, 0.0, 1.0);
      return corner;
    }

    // How far `p` is outside a capsule of half size `span` around the origin, in pixels.
    static float outside(float2 p, float2 span) {
      float r = min(span.x, span.y);
      float2 q = abs(p) - (span - r);
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    // The glass bends what is under it outward: by `bend` points at the lens's edge, and by
    // less farther in, down to nothing `deep` points in.
    constant float bend = 3.0;
    constant float deep = 30.0;
    // The names are larger in the middle. Over a rim this wide they come back to their own size
    // and place at the edge, and bend with the glass.
    constant float rim = 11.0;
    // The bend parts the colors: blue this share farther than green, red as much less. The names
    // part farther than the capsule's edge.
    constant float spread = 0.06;
    constant float rainbow = 0.34;
    constant int colors = 16;

    fragment float4 lens(
      Corner in [[stage_in]], constant Look &look [[buffer(0)]],
      texture2d<float> names [[texture(0)]]
    ) {
      constexpr sampler pick(filter::linear, address::clamp_to_zero);
      float2 at = in.position.xy;
      float2 p = at - look.center;
      float r = min(look.span.x, look.span.y);
      float2 off = p - clamp(p, -(look.span - r), look.span - r);
      float far = length(off);
      float2 normal = far > 0.001 ? off / far : float2(0.0);
      float d = far - r;
      float point = look.scale;
      if (d > 2.0 * point) { return float4(0.0); }

      float depth = max(-d, 0.0) / point;
      float shallow = saturate(1.0 - depth / deep);
      float2 bent = normal * bend * shallow * shallow * look.lift * point;
      // How far from its own place a name shows: larger in the middle, bent in the rim.
      float edge = saturate(1.0 - depth / rim);
      float2 grown = p * (1.0 / look.zoom - 1.0) * (1.0 - edge * edge);
      float2 curved =
        p * (1.0 - 1.0 / look.zoom) * edge * edge + normal * 1.2 * bend * edge * edge * look.lift * point;

      float3 ink = float3(0.0);
      float3 past = float3(0.0);
      float3 brim = float3(0.0);
      float3 total = float3(0.0);
      for (int i = 0; i < colors; i++) {
        float hue = float(i) / float(colors - 1) * 2.0 - 1.0;
        float3 share = saturate(1.0 - abs(hue - float3(-1.0, 0.0, 1.0)));
        float2 shift = bent * (1.0 + spread * hue);
        float out = outside(at + shift - look.capsuleCenter, look.capsuleSpan);
        float gone = saturate(out + 0.5);
        past += share * gone;
        brim += share * saturate(1.0 - abs(out) / (0.5 * point));
        float2 q = at + grown + curved * (1.0 + rainbow * hue);
        ink += share * names.sample(pick, q / look.size).a * (1.0 - gone);
        total += share;
      }
      ink /= total;
      past /= total;
      brim /= total;

      bool dark = look.dark > 0.5;
      // Where the glass shows what lies around the capsule, it paints the capsule under it out.
      float under = saturate(0.5 - outside(at - look.capsuleCenter, look.capsuleSpan + 1.0));
      float3 band = past * under * 0.94 * look.glass;
      float cover = max(band.r, max(band.g, band.b));
      float3 rgb = (dark ? 0.085 : 0.95) * band + (dark ? 0.22 : 0.9) * (cover - band);
      float alpha = cover;
      // The capsule's bright edge, where the glass shows it.
      float3 glint = brim * under * 0.13 * look.lift * look.glass;
      float shine = max(glint.r, max(glint.g, glint.b));
      rgb = rgb * (1.0 - shine) + glint;
      alpha = shine + alpha * (1.0 - shine);
      // The glass is a little lighter than the capsule toward its middle.
      float sheen = 0.04 * saturate(depth / 14.0) * look.glass;
      rgb = rgb * (1.0 - sheen) + sheen;
      alpha = sheen + alpha * (1.0 - sheen);

      // Light names add their colors; dark names take theirs away.
      float most = max(ink.r, max(ink.g, ink.b));
      float cut = dark ? (ink.r + ink.g + ink.b) / 3.0 : most;
      float3 name = dark ? ink : float3(most) - ink;
      rgb = name + rgb * (1.0 - cut);
      alpha = cut + alpha * (1.0 - cut);

      // A bright hairline inside the edge, brightest at the top and bottom, and a dark one
      // outside it.
      float hair = 0.5 * point;
      float lit = 0.06 + 0.24 * normal.y * normal.y;
      float inner = saturate(1.0 - abs(d + hair) / hair) * lit * look.glass;
      rgb = rgb * (1.0 - inner) + inner;
      alpha = inner + alpha * (1.0 - inner);
      float inside = saturate(0.5 - d);
      float outer =
        saturate(1.0 - abs(d - hair) / (1.5 * hair)) * (dark ? 0.5 : 0.16) * look.glass;
      return float4(rgb * inside, alpha * inside + outer * (1.0 - inside));
    }
    """
}
