#!/usr/bin/env python3
"""Compile the production metadata refresh method with controllable service replies."""
from pathlib import Path
import subprocess, tempfile
source=(Path(__file__).resolve().parents[2]/'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
method=source[source.index('    func refreshInputMetadata(on device:'):source.index('    private func defaultThinking(')]
# Logging is the only platform-specific dependency removed from the production method.
while 'os_log(' in method:
    start=method.index('os_log('); end=start+len('os_log('); depth=1
    while depth:
        depth += (method[end]=='(')-(method[end]==')'); end+=1
    method=method[:start]+method[end:]
harness='''import Foundation
struct RemoteDesktopDevice { let deviceId: String }
enum Version: Int, Comparable { case v1=1, v2=2; static func <(a:Self,b:Self)->Bool {a.rawValue<b.rawValue} }
struct Capabilities { var negotiatedProjectionVersion: Version? = .v2 }
struct Context { var scope=1; var user=1; var localDevice=1 }
struct Value { let deviceId: String; var serverTime=0; var tag="" }
struct Clock { mutating func update(serverTime:Int) {} }
final class Service {
 var inputs:[(Result<Value,Error>)->Void]=[]; var models:[(Result<Value,Error>)->Void]=[]
 func fetchInputCapabilities(deviceId:String,user:Int,localDevice:Int, completion:@escaping(Result<Value,Error>)->Void) {inputs.append(completion)}
 func fetchModels(deviceId:String,user:Int,localDevice:Int, completion:@escaping(Result<Value,Error>)->Void) {models.append(completion)}
}
final class Model {
 var isActive=true; var capabilities:Capabilities?=Capabilities(); var context:Context?=Context()
 var inputRequestGenerations:[String:Int]=[:]; var inputMetadataErrors:[String:String]=[:]
 var inputCapabilitiesByDevice:[String:Value]=[:]; var modelCatalogs:[String:Value]=[:]
 var serverClock=Clock(); let service=Service()
 static func message(for error:Error)->String {"failed"}
METHOD
}
func check(_ pass:Bool,_ title:String) {precondition(pass,title);print("PASS: "+title)}
let m=Model();let a=RemoteDesktopDevice(deviceId:"A");let b=RemoteDesktopDevice(deviceId:"B")
m.refreshInputMetadata(on:a);m.refreshInputMetadata(on:b);m.refreshInputMetadata(on:a)
m.service.models[2](.success(Value(deviceId:"A",tag:"newA")))
m.service.models[0](.success(Value(deviceId:"A",tag:"oldA")))
check(m.modelCatalogs["A"]?.tag == "newA","A-B-A old model response rejected")
m.service.models[1](.success(Value(deviceId:"B",tag:"B")))
check(m.modelCatalogs["A"]?.tag == "newA" && m.modelCatalogs["B"]?.tag == "B","model catalogs remain device scoped")
m.service.inputs[2](.success(Value(deviceId:"A",tag:"newA")))
m.service.inputs[0](.success(Value(deviceId:"A",tag:"oldA")))
check(m.inputCapabilitiesByDevice["A"]?.tag == "newA","old input capability response rejected")
m.service.inputs[1](.success(Value(deviceId:"A",tag:"wrongDevice")))
check(m.inputCapabilitiesByDevice["B"] == nil,"wrong-device input response rejected")
m.context?.scope=2
m.service.models[2](.success(Value(deviceId:"A",tag:"oldOwner")))
check(m.modelCatalogs["A"]?.tag == "newA","old-account response rejected")
m.refreshInputMetadata(on:a);m.isActive=false
m.service.models[3](.success(Value(deviceId:"A",tag:"inactive")))
check(m.modelCatalogs["A"]?.tag == "newA","inactive model ignores response")
'''.replace('METHOD',method)
with tempfile.TemporaryDirectory(prefix='device-metadata-regression-') as directory:
 p=Path(directory);(p/'main.swift').write_text(harness)
 subprocess.run(['xcrun','swiftc','-module-cache-path',str(p/'modules'),str(p/'main.swift'),'-o',str(p/'tests')],check=True)
 subprocess.run([str(p/'tests')],check=True)
