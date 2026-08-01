/**
 * logs/callLogger.js
 * Persists finished calls (telephony + web) to a daily Excel workbook — one
 * .xlsx file per calendar day, keyed off when the call started, created on
 * first write for that day. Read by the Control Panel's call-history API.
 */
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');

const LOG_DIR = path.join(__dirname, 'data');
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const HEADERS = ['Caller (From)', 'Recipient (To)', 'Stream SID', 'Call SID', 'Start Time', 'Duration', 'Conversation'];
const COLUMN_WIDTHS = [20, 20, 34, 34, 12, 10, 90];

function dateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function filePathForDateKey(dKey) {
    if (!DATE_KEY_RE.test(dKey)) throw new Error(`Invalid date key: ${dKey}`);
    return path.join(LOG_DIR, `calls_${dKey}.xlsx`);
}

function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.round(totalSeconds));
    const mins = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    return `${mins}:${ss}`;
}

function formatTime(date) {
    return date.toLocaleTimeString('en-GB'); // HH:MM:SS, 24h
}

function formatConversation(transcript) {
    return (transcript || [])
        .map(t => `${t.role === 'user' ? 'Caller' : 'Bot'}: ${t.text}`)
        .join('\n');
}

function initSheet(sheet) {
    sheet.addRow(HEADERS);
    sheet.getRow(1).font = { bold: true };
    COLUMN_WIDTHS.forEach((w, i) => {
        sheet.getColumn(i + 1).width = w;
    });
}

// Serializes writes per file so two calls ending close together can't race
// a read-modify-write on the same day's workbook and clobber each other.
const writeQueues = new Map();
function enqueueWrite(filePath, task) {
    const prev = writeQueues.get(filePath) || Promise.resolve();
    const next = prev.then(task, task);
    writeQueues.set(filePath, next.catch(() => {}));
    return next;
}

/**
 * @param {Object} record
 * @param {string} record.from
 * @param {string} record.to
 * @param {string} record.streamSid
 * @param {string} record.callSid
 * @param {Date} record.startTime
 * @param {Date} record.endTime
 * @param {Array<{role: string, text: string}>} record.transcript
 */
async function appendCallRecord(record) {
    const { from, to, streamSid, callSid, startTime, endTime, transcript } = record;
    const dKey = dateKey(startTime);
    const filePath = filePathForDateKey(dKey);
    const durationSec = (endTime.getTime() - startTime.getTime()) / 1000;

    return enqueueWrite(filePath, async () => {
        await fs.promises.mkdir(LOG_DIR, { recursive: true });

        const workbook = new ExcelJS.Workbook();
        let sheet;
        if (fs.existsSync(filePath)) {
            await workbook.xlsx.readFile(filePath);
            sheet = workbook.getWorksheet('Calls');
            if (!sheet) {
                sheet = workbook.addWorksheet('Calls');
                initSheet(sheet);
            }
        } else {
            sheet = workbook.addWorksheet('Calls');
            initSheet(sheet);
        }

        const row = sheet.addRow([
            from || 'Unknown',
            to || 'Unknown',
            streamSid || '',
            callSid || '',
            formatTime(startTime),
            formatDuration(durationSec),
            formatConversation(transcript),
        ]);
        row.alignment = { wrapText: true, vertical: 'top' };

        await workbook.xlsx.writeFile(filePath);
    });
}

/**
 * @param {string} dKey - YYYY-MM-DD
 * @returns {Promise<Array<Object>>}
 */
async function getCallHistory(dKey) {
    const filePath = filePathForDateKey(dKey);
    if (!fs.existsSync(filePath)) return [];

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.getWorksheet('Calls');
    if (!sheet) return [];

    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1) return; // header
        rows.push({
            from: row.getCell(1).value,
            to: row.getCell(2).value,
            streamSid: row.getCell(3).value,
            callSid: row.getCell(4).value,
            startTime: row.getCell(5).value,
            duration: row.getCell(6).value,
            conversation: row.getCell(7).value,
        });
    });
    return rows;
}

/** @returns {string[]} available date keys (YYYY-MM-DD), newest first */
function getAvailableDates() {
    if (!fs.existsSync(LOG_DIR)) return [];
    return fs.readdirSync(LOG_DIR)
        .map(f => f.match(/^calls_(\d{4}-\d{2}-\d{2})\.xlsx$/))
        .filter(Boolean)
        .map(m => m[1])
        .sort()
        .reverse();
}

function parseDurationToSeconds(durationStr) {
    const parts = String(durationStr || '0:0').split(':').map(Number);
    const [mins, secs] = parts.length === 2 ? parts : [0, 0];
    return (mins || 0) * 60 + (secs || 0);
}

/**
 * Aggregate KPIs for a single day — feeds the dashboard's stat tiles.
 * @param {string} dKey - YYYY-MM-DD
 */
async function getDailySummary(dKey) {
    const rows = await getCallHistory(dKey);
    const totalCalls = rows.length;
    const totalDurationSec = rows.reduce((sum, r) => sum + parseDurationToSeconds(r.duration), 0);
    const avgDurationSec = totalCalls > 0 ? totalDurationSec / totalCalls : 0;
    return { totalCalls, totalDurationSec, avgDurationSec };
}

/** @param {string} dKey - YYYY-MM-DD @returns {string} the previous calendar day's key */
function previousDateKey(dKey) {
    const d = new Date(`${dKey}T00:00:00`);
    d.setDate(d.getDate() - 1);
    return dateKey(d);
}

module.exports = {
    appendCallRecord,
    getCallHistory,
    getAvailableDates,
    getDailySummary,
    dateKey,
    previousDateKey,
    DATE_KEY_RE
};
