import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// Web interface
app.use(express.static(path.join(__dirname, 'public')));

// Music files
app.use('/media', express.static(path.join(__dirname, 'media')));

app.listen(PORT, () => {
  console.log(`Audio Central running at http://localhost:${PORT}`);
});
