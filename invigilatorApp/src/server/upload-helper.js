const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_REQUEST_BYTES = MAX_IMAGE_BYTES + 512 * 1024; // 5 MB + form fields overhead
const MAX_DIMENSION = 1600;

const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp'
]);

/**
 * Detect actual image format from binary magic bytes.
 */
function detectImageFormat(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

    // JPEG: FF D8 FF
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
        return { ext: 'jpg', mime: 'image/jpeg' };
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer[0] === 0x89 && buffer[1] === 0x50 &&
        buffer[2] === 0x4E && buffer[3] === 0x47 &&
        buffer[4] === 0x0D && buffer[5] === 0x0A &&
        buffer[6] === 0x1A && buffer[7] === 0x0A
    ) {
        return { ext: 'png', mime: 'image/png' };
    }

    // WebP: RIFF....WEBP
    if (
        buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
        buffer.slice(8, 12).toString('ascii') === 'WEBP'
    ) {
        return { ext: 'webp', mime: 'image/webp' };
    }

    return null;
}

/**
 * Parse a multipart/form-data request safely into { fields, files } without external deps.
 */
function parseMultipartFormData(req, maxFileBytes = MAX_IMAGE_BYTES) {
    return new Promise((resolve, reject) => {
        const contentType = req.headers['content-type'] || '';
        const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
        if (!boundaryMatch) {
            const err = new Error('Missing multipart boundary');
            err.statusCode = 400;
            reject(err);
            return;
        }

        const boundary = boundaryMatch[1] || boundaryMatch[2];
        const boundaryBuf = Buffer.from(`--${boundary}`);
        const chunks = [];
        let totalLength = 0;
        let aborted = false;

        req.on('data', (chunk) => {
            if (aborted) return;
            totalLength += chunk.length;
            if (totalLength > MAX_REQUEST_BYTES) {
                aborted = true;
                const err = new Error('Uploaded payload exceeds the 5MB maximum file size limit.');
                err.statusCode = 413;
                reject(err);
                return;
            }
            chunks.push(chunk);
        });

        req.on('error', (err) => {
            if (!aborted) reject(err);
        });

        req.on('end', () => {
            if (aborted) return;
            try {
                const body = Buffer.concat(chunks);
                const fields = {};
                const files = {};

                let start = body.indexOf(boundaryBuf);
                while (start !== -1) {
                    const nextBoundary = body.indexOf(boundaryBuf, start + boundaryBuf.length);
                    if (nextBoundary === -1) break;

                    // Strip leading CRLF after boundary and trailing CRLF before next boundary
                    let partStart = start + boundaryBuf.length;
                    if (body[partStart] === 0x0D && body[partStart + 1] === 0x0A) {
                        partStart += 2;
                    }
                    let partEnd = nextBoundary;
                    if (body[partEnd - 2] === 0x0D && body[partEnd - 1] === 0x0A) {
                        partEnd -= 2;
                    }

                    if (partEnd > partStart) {
                        const part = body.slice(partStart, partEnd);
                        const headerSep = part.indexOf(Buffer.from('\r\n\r\n'));
                        if (headerSep !== -1) {
                            const headerStr = part.slice(0, headerSep).toString('utf8');
                            const contentBuf = part.slice(headerSep + 4);

                            const nameMatch = headerStr.match(/name="([^"]+)"/i);
                            if (nameMatch) {
                                const fieldName = nameMatch[1];
                                const fileMatch = headerStr.match(/filename="([^"]*)"/i);

                                if (fileMatch && fileMatch[1]) {
                                    const mimeMatch = headerStr.match(/Content-Type:\s*([^\r\n;]+)/i);
                                    const mimeType = mimeMatch ? mimeMatch[1].trim().toLowerCase() : 'application/octet-stream';

                                    if (contentBuf.length > maxFileBytes) {
                                        const err = new Error('Image file exceeds maximum allowed size of 5MB.');
                                        err.statusCode = 413;
                                        reject(err);
                                        return;
                                    }

                                    const detected = detectImageFormat(contentBuf);
                                    if (!detected || (!ALLOWED_MIME_TYPES.has(mimeType) && mimeType !== 'application/octet-stream')) {
                                        const err = new Error('Invalid image format. Only JPG, PNG, and WebP images are allowed.');
                                        err.statusCode = 400;
                                        reject(err);
                                        return;
                                    }

                                    files[fieldName] = {
                                        fieldname: fieldName,
                                        originalname: path.basename(fileMatch[1]),
                                        mimetype: detected.mime,
                                        ext: detected.ext,
                                        buffer: contentBuf,
                                        size: contentBuf.length
                                    };
                                } else {
                                    fields[fieldName] = contentBuf.toString('utf8');
                                }
                            }
                        }
                    }

                    start = nextBoundary;
                }

                resolve({ fields, files });
            } catch (parseErr) {
                parseErr.statusCode = 400;
                reject(parseErr);
            }
        });
    });
}

/**
 * Optimize/compress an uploaded image buffer using Electron's nativeImage when available
 * and save it to outputDir. Returns saved file metadata + relative imageUrl.
 */
function optimizeAndSaveImage(file, outputDir) {
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    const detected = detectImageFormat(file.buffer);
    if (!detected) {
        const err = new Error('Unsupported or corrupted image file. Allowed: JPG, PNG, WebP.');
        err.statusCode = 400;
        throw err;
    }

    let finalBuffer = file.buffer;
    let finalExt = detected.ext;

    try {
        // Available when running inside Electron main process
        const electron = require('electron');
        const nativeImage = electron && electron.nativeImage;

        if (nativeImage && typeof nativeImage.createFromBuffer === 'function') {
            let img = nativeImage.createFromBuffer(file.buffer);
            if (img && !img.isEmpty()) {
                const { width, height } = img.getSize();
                let wasResized = false;

                if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
                    const scale = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
                    img = img.resize({
                        width: Math.max(1, Math.round(width * scale)),
                        height: Math.max(1, Math.round(height * scale)),
                        quality: 'good'
                    });
                    wasResized = true;
                }

                if (detected.ext === 'jpg') {
                    const jpgBuf = img.toJPEG(82);
                    if (jpgBuf && jpgBuf.length > 0 && (wasResized || jpgBuf.length < file.buffer.length)) {
                        finalBuffer = jpgBuf;
                    }
                } else if (detected.ext === 'png') {
                    const pngBuf = img.toPNG();
                    if (pngBuf && pngBuf.length > 0 && (wasResized || pngBuf.length < file.buffer.length)) {
                        finalBuffer = pngBuf;
                    }
                } else if (detected.ext === 'webp' && wasResized) {
                    const jpgBuf = img.toJPEG(85);
                    if (jpgBuf && jpgBuf.length > 0 && jpgBuf.length < file.buffer.length) {
                        finalBuffer = jpgBuf;
                        finalExt = 'jpg';
                    }
                }
            }
        }
    } catch (optErr) {
        console.warn('Image optimization skipped, storing original validated buffer:', optErr.message);
    }

    const filename = `q_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${finalExt}`;
    const fullPath = path.join(outputDir, filename);
    fs.writeFileSync(fullPath, finalBuffer);

    return {
        filename,
        imageUrl: `/uploads/questions/${filename}`,
        originalSize: file.buffer.length,
        size: finalBuffer.length,
        optimized: finalBuffer.length < file.buffer.length
    };
}

/**
 * Safely delete an image file stored under /uploads/questions/
 */
function deleteLocalQuestionImage(imageUrl, questionsUploadsDir) {
    if (!imageUrl || typeof imageUrl !== 'string') return false;
    const prefix = '/uploads/questions/';
    if (!imageUrl.startsWith(prefix)) return false;

    const filename = path.basename(imageUrl.slice(prefix.length));
    if (!filename) return false;

    const targetPath = path.join(questionsUploadsDir, filename);
    if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
        return true;
    }
    return false;
}

module.exports = {
    MAX_IMAGE_BYTES,
    detectImageFormat,
    parseMultipartFormData,
    optimizeAndSaveImage,
    deleteLocalQuestionImage
};
