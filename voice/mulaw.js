/**
 * voice/mulaw.js
 * G.711 μ-law (mu-law) encoder and decoder
 * Standard ITU-T lookup table for telephony audio (8kHz, 8-bit)
 *
 * Used to convert between:
 *   - μ-law bytes (Twilio / Smartflo media stream format)
 *   - Linear PCM 16-bit signed integers
 *   - Float32 for Web Audio playback
 */

// ─── Standard ITU-T G.711 Decode Table (μ-law → PCM16) ──────────────────────

const MULAW_TO_PCM16 = new Int16Array([
    -32124, -31100, -30076, -29052, -28028, -27004, -25980, -24956,
    -23932, -22908, -21884, -20860, -19836, -18812, -17788, -16764,
    -15996, -15484, -14972, -14460, -13948, -13436, -12924, -12412,
    -11900, -11388, -10876, -10364,  -9852,  -9340,  -8828,  -8316,
     -7932,  -7676,  -7420,  -7164,  -6908,  -6652,  -6396,  -6140,
     -5884,  -5628,  -5372,  -5116,  -4860,  -4604,  -4348,  -4092,
     -3896,  -3768,  -3640,  -3512,  -3384,  -3256,  -3128,  -3000,
     -2872,  -2744,  -2616,  -2488,  -2360,  -2232,  -2104,  -1976,
     -1880,  -1816,  -1752,  -1688,  -1624,  -1560,  -1496,  -1432,
     -1368,  -1304,  -1240,  -1176,  -1112,  -1048,   -984,   -920,
      -872,   -840,   -808,   -776,   -744,   -712,   -680,   -648,
      -616,   -584,   -552,   -520,   -488,   -456,   -424,   -392,
      -368,   -352,   -336,   -320,   -304,   -288,   -272,   -256,
      -240,   -224,   -208,   -192,   -176,   -160,   -144,   -128,
      -116,   -108,   -100,    -92,    -84,    -76,    -68,    -60,
       -52,    -44,    -36,    -28,    -20,    -12,     -4,      0,
     32124,  31100,  30076,  29052,  28028,  27004,  25980,  24956,
     23932,  22908,  21884,  20860,  19836,  18812,  17788,  16764,
     15996,  15484,  14972,  14460,  13948,  13436,  12924,  12412,
     11900,  11388,  10876,  10364,   9852,   9340,   8828,   8316,
      7932,   7676,   7420,   7164,   6908,   6652,   6396,   6140,
      5884,   5628,   5372,   5116,   4860,   4604,   4348,   4092,
      3896,   3768,   3640,   3512,   3384,   3256,   3128,   3000,
      2872,   2744,   2616,   2488,   2360,   2232,   2104,   1976,
      1880,   1816,   1752,   1688,   1624,   1560,   1496,   1432,
      1368,   1304,   1240,   1176,   1112,   1048,    984,    920,
       872,    840,    808,    776,    744,    712,    680,    648,
       616,    584,    552,    520,    488,    456,    424,    392,
       368,    352,    336,    320,    304,    288,    272,    256,
       240,    224,    208,    192,    176,    160,    144,    128,
       116,    108,    100,     92,     84,     76,     68,     60,
        52,     44,     36,     28,     20,     12,      4,      0
]);

/**
 * Decode a μ-law byte buffer into Int16 PCM samples.
 * @param {Buffer|Uint8Array} mulawBuffer
 * @returns {Int16Array} PCM16 samples at 8kHz
 */
function mulawDecode(mulawBuffer) {
    const pcm16 = new Int16Array(mulawBuffer.length);
    for (let i = 0; i < mulawBuffer.length; i++) {
        pcm16[i] = MULAW_TO_PCM16[mulawBuffer[i] & 0xFF];
    }
    return pcm16;
}

/**
 * Encode a single PCM16 sample to μ-law byte.
 * @param {number} pcmSample - Signed 16-bit PCM sample (-32768 to 32767)
 * @returns {number} μ-law encoded byte (0–255)
 */
function pcm16ToMulaw(pcmSample) {
    let sign = (pcmSample >> 8) & 0x80;
    if (sign !== 0) pcmSample = -pcmSample;
    if (pcmSample > 32635) pcmSample = 32635;
    pcmSample += 0x84;
    let exponent = 7;
    for (let expMask = 0x4000; (pcmSample & expMask) === 0 && exponent > 0; expMask >>= 1) {
        exponent--;
    }
    const mantissa = (pcmSample >> (exponent + 3)) & 0x0f;
    return (~(sign | (exponent << 4) | mantissa)) & 0xFF;
}

/**
 * Encode an entire Int16Array (PCM16) buffer to μ-law bytes.
 * @param {Int16Array} pcm16Buffer
 * @returns {Buffer} μ-law encoded bytes
 */
function mulawEncode(pcm16Buffer) {
    const output = Buffer.alloc(pcm16Buffer.length);
    for (let i = 0; i < pcm16Buffer.length; i++) {
        output[i] = pcm16ToMulaw(pcm16Buffer[i]);
    }
    return output;
}

/**
 * Decode μ-law bytes from a base64 string into a Buffer of PCM16 samples.
 * Convenience wrapper for Twilio/Smartflo media stream payloads.
 * @param {string} base64Payload
 * @returns {Int16Array} PCM16 samples at 8kHz
 */
function base64MulawToPcm16(base64Payload) {
    const mulawBuffer = Buffer.from(base64Payload, 'base64');
    return mulawDecode(mulawBuffer);
}

/**
 * Encode PCM16 samples into a base64 μ-law string ready to send back
 * to Twilio/Smartflo as a media event payload.
 * @param {Int16Array} pcm16Buffer
 * @returns {string} base64-encoded μ-law
 */
function pcm16ToBase64Mulaw(pcm16Buffer) {
    return mulawEncode(pcm16Buffer).toString('base64');
}

/**
 * Convert a Node.js Buffer (μ-law) to a WAV file Buffer at 8kHz, mono.
 * Useful for passing audio to Whisper STT which prefers wav/mp3.
 * @param {Buffer} mulawBuf
 * @returns {Buffer} WAV buffer
 */
function mulawToWav(mulawBuf) {
    const pcm16 = mulawDecode(mulawBuf);
    const sampleRate = 8000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);
    const dataSize = pcm16.length * 2;
    const headerSize = 44;

    const wav = Buffer.alloc(headerSize + dataSize);

    // RIFF header
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write('WAVE', 8);
    wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16);          // PCM sub-chunk size
    wav.writeUInt16LE(1, 20);           // PCM format
    wav.writeUInt16LE(numChannels, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(byteRate, 28);
    wav.writeUInt16LE(blockAlign, 32);
    wav.writeUInt16LE(bitsPerSample, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(dataSize, 40);

    for (let i = 0; i < pcm16.length; i++) {
        wav.writeInt16LE(pcm16[i], headerSize + i * 2);
    }

    return wav;
}

module.exports = {
    MULAW_TO_PCM16,
    mulawDecode,
    mulawEncode,
    pcm16ToMulaw,
    base64MulawToPcm16,
    pcm16ToBase64Mulaw,
    mulawToWav
};
