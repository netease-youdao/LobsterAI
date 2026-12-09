import com.android.ide.common.vectordrawable.Svg2Vector;
import java.nio.file.*;
import java.io.*;
public class SyncAgentIcons {
 public static void main(String[] args) throws Exception {
  try(var files = Files.list(Path.of(args[0]))) {
   for(Path source : files.filter(p -> p.toString().endsWith(".svg")).sorted().toList()) {
    String name = "agent_avatar_" + source.getFileName().toString().replace(".svg", "").replace('-', '_') + ".xml";
    try(var out = Files.newOutputStream(Path.of(args[1], name))) {
     String errors = Svg2Vector.parseSvgToXml(source, out);
     if (!errors.isBlank()) throw new IOException(source + ": " + errors);
    }
   }
  }
 }
}
