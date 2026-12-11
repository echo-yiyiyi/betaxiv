// betaXiv: show the phone pairing QR code in a native window (no browser needed).
// Run: ./betaxiv.sh phone (or osascript -l JavaScript phone-qr.js http://localhost:8787 [icon.png])
// It asks the betaXiv server for the link, draws the QR code with Core Image and shows it in a dialog.
ObjC.import("AppKit");
ObjC.import("CoreImage");

function run(argv) {
  const base = argv[0] || "http://localhost:8787";
  const icon = argv[1] ? $.NSImage.alloc.initWithContentsOfFile($(argv[1])) : null;
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  app.activateIgnoringOtherApps(true);
  const alert = (title, text) => {
    const a = $.NSAlert.alloc.init;
    a.messageText = title; a.informativeText = text;
    a.addButtonWithTitle("OK"); a.runModal;
  };

  // the server knows the pairing key and whether Tailscale is up and sharing
  const data = $.NSData.dataWithContentsOfURL($.NSURL.URLWithString(base + "/api/mobile"));
  if (!data || data.isNil()) return alert("betaXiv is not running", "Start betaXiv first, then try again.");
  const info = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
  const ts = info.tailscale || {};
  if (!ts.running) return alert("Tailscale is not connected", "Phone access goes through Tailscale. Sign in to Tailscale on this Mac (see the README, \"On your phone\"), then try again.");
  if (!ts.serving) {
    // share it now: that is what this window is for
    const req = $.NSMutableURLRequest.requestWithURL($.NSURL.URLWithString(base + "/api/mobile/serve"));
    req.HTTPMethod = "POST";
    req.setValueForHTTPHeaderField("application/json", "Content-Type");
    req.HTTPBody = $("{}").dataUsingEncoding($.NSUTF8StringEncoding);
    $.NSURLConnection.sendSynchronousRequestReturningResponseError(req, null, null);
  }
  const url = "https://" + ts.dns + "/m/?k=" + encodeURIComponent(info.token);

  // the QR code, scaled up sharply (nearest neighbour) to 300 points
  const f = $.CIFilter.filterWithName("CIQRCodeGenerator");
  f.setValueForKey($(url).dataUsingEncoding($.NSUTF8StringEncoding), "inputMessage");
  f.setValueForKey($("M"), "inputCorrectionLevel");
  const ci = f.outputImage.imageByApplyingTransform($.CGAffineTransformMakeScale(10, 10));
  const rep = $.NSCIImageRep.imageRepWithCIImage(ci);
  const img = $.NSImage.alloc.initWithSize(rep.size);
  img.addRepresentation(rep);
  const view = $.NSImageView.alloc.initWithFrame($.NSMakeRect(0, 0, 300, 300));
  view.image = img;
  view.imageScaling = $.NSImageScaleProportionallyUpOrDown;

  const a = $.NSAlert.alloc.init;
  if (icon && !icon.isNil()) a.icon = icon;
  a.messageText = "Scan with your iPhone";
  a.informativeText = "Open the iPhone Camera and point it here. Open the link in Safari, then tap Share → Add to Home Screen.\n\nThe phone needs Tailscale switched on. This link pairs a device: treat it like a password.";
  a.accessoryView = view;
  a.addButtonWithTitle("Done");
  a.addButtonWithTitle("Copy link");
  if (a.runModal == $.NSAlertSecondButtonReturn) {
    const pb = $.NSPasteboard.generalPasteboard;
    pb.clearContents;
    pb.setStringForType($(url), $.NSPasteboardTypeString);
  }
}
