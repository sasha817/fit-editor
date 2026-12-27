import express from 'express';
import multer from 'multer';
import { Decoder, Stream } from '@garmin/fitsdk';
import { previewFix } from '../helpers/semiAutomaticFix';
import { patchFitFile } from '../helpers/fitBinaryPatcher';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });

interface IntervalEdit {
  interval: number;
  type: 'swim' | 'pause';
  length: number;
  swim_stroke?: string;
}

// --- Preview endpoint: shows what fixes would be applied ---
router.post('/analyze-fix', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const stream = Stream.fromBuffer(req.file.buffer);
  const decoder = new Decoder(stream);

  if (!decoder.isFIT() || !decoder.checkIntegrity()) {
    return res.status(422).json({ error: 'Corrupt FIT file' });
  }

  const { messages } = decoder.read();
  const preview = previewFix(messages);

  res.json(preview);
});

// --- Export endpoint: binary patch the original file ---
router.post('/export-fit', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const semiAutomatic = req.body.semiAutomatic === 'true';
  const poolLength = req.body.poolLength ? parseFloat(req.body.poolLength) : undefined;
  const poolLengthUnit = req.body.poolLengthUnit || undefined;

  console.log('=== Binary patch export ===');
  console.log('Semi-automatic fix:', semiAutomatic);
  console.log('Pool length override:', poolLength, poolLengthUnit);

  try {
    const result = patchFitFile(req.file.buffer, semiAutomatic, poolLength, poolLengthUnit);
    result.log.forEach(line => console.log(line));

    const baseName = req.file.originalname.replace(/\.fit$/i, '');
    const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').split('.')[0];
    res.setHeader('Content-Disposition', `attachment; filename=${baseName}_fixed_${timestamp}.fit`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(result.buffer);
  } catch (err: any) {
    console.error('Export failed:', err);
    res.status(500).json({ error: err.message || 'Export failed' });
  }
});

export default router;
