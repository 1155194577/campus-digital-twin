const PRINTER_LINE = "The Creality K1C in the CUHK Library has a 220 × 220 × 250 mm build volume, so campus models need to be resized and checked for printable detail.";

export function replyFor(text: string): string {
  const prompt = text.toLowerCase();
  const mentionsPrinter = /\b(k1c|printer)\b/.test(prompt);
  const printerDetails = mentionsPrinter ? ` ${PRINTER_LINE}` : "";
  if (/\buniversity\s+station\b|大學站/.test(prompt)) {
    return `University Station area noted. The full agent will draw the bounds around the station, resize them to the K1C plate and hand you a ready-to-slice STL.${printerDetails}`;
  }
  if (/\bnew\s+asia\b|新亞/.test(prompt)) {
    return `New Asia College noted. The full agent will outline the college, keep hostels and landmarks recognizable, resize the model for the K1C and hand you a ready-to-slice STL.${printerDetails}`;
  }
  if (mentionsPrinter) {
    return PRINTER_LINE;
  }
  return `Got it: "${text}". ${PRINTER_LINE} This preview only shows a scripted reply; it does not prepare a file or send a print job.`;
}
