// Verification: docx -> questions pipeline must keep images attached to the
// right question and produce clean, uniquely-lettered options.
const fs = require('fs');
const Parser = require('./invigilatorApp/shared-lib/utils/document-parser.js');

(async () => {
    const parser = new Parser();
    const failures = [];

    const checkDoc = async (file, expected) => {
        const qs = await parser.parseQuestionsDocument(fs.readFileSync(file));
        console.log('==', file, 'questions:', qs.length);

        for (const q of qs) {
            const letters = q.options.map(o => o.letter);
            const unique = new Set(letters);
            const placeholderOption = q.options.some(o => /\bimage\b|\bhere in Word\b/i.test(o.text));
            const imgCount = (q.images && q.images.length) || 0;
            console.log(
                ' Q' + q.id,
                'opts=' + JSON.stringify(q.options.map(o => o.letter + ':' + o.text.slice(0, 18))),
                'ans=' + q.correctAnswer,
                'imgs=' + imgCount
            );
            if (unique.size !== letters.length) failures.push(file + ' Q' + q.id + ': duplicate option letters ' + letters);
            if (placeholderOption) failures.push(file + ' Q' + q.id + ': image placeholder leaked into options');
            if (q.correctAnswer && !unique.has(q.correctAnswer)) failures.push(file + ' Q' + q.id + ': correct answer letter missing from options');
            q.images && q.images.forEach(u => {
                if (!/^data:image\/(png|jpe?g|gif|bmp|webp|svg\+xml);base64,/i.test(u)) {
                    failures.push(file + ' Q' + q.id + ': unsupported image payload prefix ' + u.slice(0, 40));
                }
            });
        }

        for (const [id, wantImgs] of Object.entries(expected)) {
            const q = qs.find(x => String(x.id) === String(id));
            const got = q && q.images ? q.images.length : (q && q.imageUrl ? 1 : 0);
            if (got !== wantImgs) failures.push(file + ' Q' + id + ': expected ' + wantImgs + ' image(s), got ' + got);
        }
        return qs;
    };

    await checkDoc('Q1.docx', { 1: 0, 2: 1, 3: 1, 4: 0 }); // Q1.docx embeds its single JPEG under Q2/Q3 only
    await checkDoc('test-documents/Test_Mixed_Question_Paper.docx', { 5: 1, 6: 1, 7: 1 });

    if (failures.length) {
        console.error('FAILURES:\n' + failures.join('\n'));
        process.exit(1);
    }
    console.log('ALL PARSER IMAGE CHECKS PASSED');
})();
