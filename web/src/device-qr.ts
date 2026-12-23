// QR local para emparejar dispositivos (se carga solo con la pantalla de dispositivos, no en el núcleo de la app).
import qrcode from "qrcode-generator";

export function localQrSvg(link: string): string {
  const code = qrcode(0, "M");
  code.addData(link);
  code.make();
  return code.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}
