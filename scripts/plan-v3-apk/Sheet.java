import java.awt.Color;
import java.awt.image.BufferedImage;
import javax.imageio.ImageIO;

// Deterministic two-sheet drawing. No media or external I/O.
class Sheet {
  public static void main(String[] args) throws Exception {
    var image = new BufferedImage(256,160,BufferedImage.TYPE_INT_RGB);
    var g=image.createGraphics();
    var left=args[0].equals("A");
    g.setColor(Color.WHITE);
    g.fillRect(0,0,256,160);
    g.setColor(left ? new Color(192,24,24) : new Color(24,60,192));
    g.fillRect(12,12,232,136);
    g.setColor(Color.WHITE);
    g.fillRect(left ? 108 : 146,12,6,136);
    g.fillRect(12,74,96,6);
    g.dispose();
    ImageIO.write(image,"jpeg",System.out);
  }
}
