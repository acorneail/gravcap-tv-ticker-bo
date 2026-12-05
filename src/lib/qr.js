// QR codes for authenticator-app setup. Rendered on the server so the secret never goes to a third-party QR service.
import { renderSVG } from "uqr";

export function qrSvg(text) {
  return renderSVG(String(text), { border: 2, ecc: "M" });
}
