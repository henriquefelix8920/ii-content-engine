import 'dotenv/config';
import path from 'path';
import { generateImage, IMAGE_MODELS } from './shared/generate-image.js';

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('Set OPENAI_API_KEY as a Codespaces secret before running this test.');
  }

  const prompt = process.argv.slice(2).join(' ').trim()
    || 'A friendly orange character holding a tiny creator studio microphone, cinematic 3D illustration, vertical social media composition, no text';

  const outputDir = path.resolve('output/openai-image-test');
  const outputPath = await generateImage(
    { openaiApiKey: process.env.OPENAI_API_KEY },
    prompt,
    {
      model: IMAGE_MODELS.openai,
      aspectRatio: '9:16',
      outDir: outputDir,
    }
  );

  console.log('');
  console.log('OpenAI image test succeeded.');
  console.log(`Image: ${outputPath}`);
  console.log('Spend report: npm run spend:report');
}

main().catch((error) => {
  console.error('OpenAI image test failed:', error.message);
  process.exit(1);
});
