import Cocoa
class Lab: NSObject, NSApplicationDelegate {
  var count = 0
  let window = NSWindow(contentRect:NSRect(x:48, y:90, width:480,height:340),styleMask:[.titled,.closable],backing:.buffered,defer:false)
  let tally = NSTextField(labelWithString:"0")
  let goal = NSTextField(labelWithString:"操作测试  ·  目标 5 次")
  let bar = NSProgressIndicator(frame: NSRect(x:68,y:105,width:344,height:18))
  func applicationDidFinishLaunching(_ notification: Notification) {
    window.title = "CountLab  ·  计数器"
    window.backgroundColor=NSColor(calibratedRed:0.93, green:0.975,blue:0.965,alpha:1)
    window.isReleasedWhenClosed=false
    window.appearance=NSAppearance(named:.aqua)
    let view=window.contentView!
    goal.frame=NSRect(x:18,y:262,width:444,height:36); goal.alignment = .center
    goal.font=NSFont.systemFont(ofSize:20,weight:.medium); goal.textColor=NSColor(calibratedRed:0.02,green:0.4,blue:0.32,alpha:1)
    view.addSubview(goal)
    tally.frame=NSRect(x:50,y:133,width:380,height:114); tally.alignment = .center
    tally.font=NSFont.monospacedDigitSystemFont(ofSize:94,weight:.semibold);tally.textColor=NSColor(calibratedRed:0.02,green:0.21,blue:0.22,alpha:1)
    view.addSubview(tally);bar.isIndeterminate=false;bar.maxValue=5;bar.minValue=0;view.addSubview(bar)
    for (i,title) in ["重置","加一"].enumerated() {
      let b=NSButton(title:title,target:self,action:#selector(press))
      b.tag=i;b.frame=NSRect(x:62+185*i,y:31,width:166,height:52);b.bezelStyle = .rounded;b.controlSize = .large;b.font=NSFont.systemFont(ofSize:18)
      if i==1 { b.hasDestructiveAction=false; b.bezelColor = .systemTeal }
      view.addSubview(b)
    }
    window.orderFrontRegardless()
    print("READY",window.windowNumber);fflush(stdout)
  }
  @objc func press(_ button: NSButton){
    count=button.tag==1 ? count+1:0
    tally.stringValue=String(count);bar.doubleValue=Double(count)
    goal.stringValue=count==5 ? "已完成  ·  5 次" : "操作测试  ·  目标 5 次"
    print("COUNT",count,Date().timeIntervalSince1970);fflush(stdout)
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
}
let app=NSApplication.shared
let lab=Lab();app.delegate=lab; app.setActivationPolicy(.regular);app.run()
