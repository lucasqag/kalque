/**
 * Pressão — backend para a planilha do Google Drive.
 *
 * COMO USAR (uma vez só):
 *  1. Crie uma planilha nova no Google Drive (sheets.new).
 *  2. Menu  Extensões → Apps Script.
 *  3. Apague o conteúdo do editor e cole TODO este arquivo.
 *  4. Troque o valor de TOKEN abaixo por uma senha sua qualquer.
 *  5. Implantar → Nova implantação → tipo "App da Web":
 *        Executar como:      Eu
 *        Quem pode acessar:  Qualquer pessoa
 *     Autorize quando o Google pedir (é o seu próprio script).
 *  6. Copie a URL que termina em /exec e cole no app, junto com o TOKEN.
 */

// ⚠️ TROQUE por uma senha sua. Use a mesma no app.
const TOKEN = 'troque-este-token';

const SHEET_NAME = 'Medições';
const PHOTO_FOLDER = 'Pressão — fotos';

const HEADERS = [
  'ID', 'Data', 'Hora', 'Sistólica', 'Diastólica', 'Pulso',
  'Classificação', 'Braço', 'Observação', 'Origem', 'Foto', 'Registrado em'
];

/** Ping pelo navegador: abrir a URL /exec deve mostrar {"ok":true,...} */
function doGet(e) {
  const token = e && e.parameter ? e.parameter.token : '';
  if (token !== TOKEN) return json({ ok: false, error: 'Token inválido' });
  return json({ ok: true, pong: true, planilha: SpreadsheetApp.getActiveSpreadsheet().getName() });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return json({ ok: false, error: 'Planilha ocupada, tente de novo' });
  }
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.token !== TOKEN) return json({ ok: false, error: 'Token inválido' });

    const sheet = getSheet();

    if (body.action === 'ping') {
      return json({ ok: true, pong: true, planilha: SpreadsheetApp.getActiveSpreadsheet().getName(), linhas: Math.max(0, sheet.getLastRow() - 1) });
    }

    const r = body.record || {};
    if (!r.id) return json({ ok: false, error: 'Registro sem id' });

    // Idempotência: se o mesmo id já foi gravado (retry de rede), não duplica.
    const existing = findRowById(sheet, r.id);
    if (existing > 0) return json({ ok: true, linha: existing, duplicado: true });

    let photoUrl = '';
    if (r.photo) {
      try {
        photoUrl = savePhoto(r.photo, r.id, r.date, r.time);
      } catch (err) {
        photoUrl = 'erro ao salvar foto: ' + err;
      }
    }

    sheet.appendRow([
      r.id,
      toDate(r.date),
      r.time || '',
      num(r.sys),
      num(r.dia),
      num(r.pulse),
      r.category || '',
      r.arm || '',
      r.note || '',
      r.source || '',
      photoUrl,
      new Date()
    ]);

    const row = sheet.getLastRow();
    formatRow(sheet, row);
    return json({ ok: true, linha: row, foto: photoUrl });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- helpers ---------- */

function getSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    const head = sheet.getRange(1, 1, 1, HEADERS.length);
    head.setFontWeight('bold').setBackground('#14213D').setFontColor('#FFFFFF');
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(1, 150);
    sheet.setColumnWidth(9, 220);
  }
  return sheet;
}

function findRowById(sheet, id) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2;
  }
  return 0;
}

function num(v) {
  const n = Number(v);
  return isFinite(n) && v !== '' && v !== null ? n : '';
}

/** 'AAAA-MM-DD' → objeto Date, para a planilha guardar data de verdade. */
function toDate(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s || '';
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Formata a linha: datas legíveis e cor conforme a classificação. */
function formatRow(sheet, row) {
  sheet.getRange(row, 2).setNumberFormat('dd/mm/yyyy');
  sheet.getRange(row, 3).setNumberFormat('hh:mm');
  sheet.getRange(row, 12).setNumberFormat('dd/mm/yyyy hh:mm');

  const cat = String(sheet.getRange(row, 7).getValue());
  const colors = {
    'Ótima': '#E7F3EC',
    'Normal': '#E7F3EC',
    'Limítrofe': '#FFF6E0',
    'Hipertensão 1': '#FDEBD9',
    'Hipertensão 2': '#FBDDDD',
    'Hipertensão 3': '#F6C7C7',
    'Crise hipertensiva': '#F1A9A9',
    'Hipotensão': '#E4ECFA'
  };
  const bg = colors[cat];
  if (bg) sheet.getRange(row, 1, 1, HEADERS.length).setBackground(bg);
}

/** Salva a foto numa pasta do Drive e devolve o link. */
function savePhoto(dataUrl, id, date, time) {
  const m = String(dataUrl).match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
  if (!m) return '';
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], 'pressao-' + date + '-' + String(time).replace(':', 'h') + '-' + id.slice(-4) + '.jpg');
  const folder = getFolder();
  const file = folder.createFile(blob);
  return file.getUrl();
}

function getFolder() {
  const it = DriveApp.getFoldersByName(PHOTO_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_FOLDER);
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
