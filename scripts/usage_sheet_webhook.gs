/**
 * FrameCraft Usage Log — Google Apps Script Webhook
 *
 * Setup (takes ~1 minute):
 * 1. Open your "FrameCraft Usage Log" Google Sheet.
 * 2. Click Extensions -> Apps Script.
 * 3. Paste this code and click Save.
 * 4. Click Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 5. Copy the Web App URL and add it as USAGE_WEBHOOK_URL in Render env vars.
 */
function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('Logs') || ss.getSheets()[0];
    sheet.appendRow([
      data.tsUtc || new Date().toISOString(),
      data.dateIst || '',
      data.action || '',
      data.model || '',
      data.authSource || '',
      Number(data.inputTokens || 0),
      Number(data.outputTokens || 0),
      Number(data.thoughtTokens || 0),
      Number(data.imageOutputTokens || 0),
      Number(data.totalTokens || 0),
      Number(data.costUsd || 0),
      Number(data.costInr || 0),
      data.status || 'OK',
      data.error || ''
    ]);
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
