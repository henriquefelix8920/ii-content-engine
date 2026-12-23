import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generateCarouselResearchArtifact } from '../carousel/create-research-artifact.js';
import { generateSlideshowV2 } from '../carousel/generate-slideshow.js';
import { CAROUSELS_DIR, OUTPUT_DIR, PROMPTS_DIR, ROOT_DIR } from '../core/paths.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY_BYTES = 12 * 1024;
const jobs = new Map();
let activeJobId = null;

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function safeSlug(value, fallback = 'carousel') {
  const slug = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  return slug || fallback;
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error('A solicitação é muito grande.'));
        request.destroy();
        return;
      }
      body += chunk;
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        reject(new Error('O formulário enviou dados inválidos.'));
      }
    });
    request.on('error', reject);
  });
}

function getJobView(job) {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    message: job.message,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    result: job.result || null,
    error: job.error || null,
  };
}

function pruneJobs() {
  const completed = [...jobs.values()]
    .filter((job) => job.status === 'completed' || job.status === 'failed')
    .sort((a, b) => b.createdAt - a.createdAt);

  for (const job of completed.slice(15)) {
    jobs.delete(job.id);
  }
}

async function runCarouselJob(job, options) {
  const previousQuality = process.env.OPENAI_IMAGE_QUALITY;
  activeJobId = job.id;

  try {
    if (options.quality) {
      process.env.OPENAI_IMAGE_QUALITY = options.quality;
    }

    job.status = 'running';
    job.stage = 'Criando roteiro';
    job.message = 'A OpenAI está estruturando o conteúdo e os textos dos slides.';
    job.updatedAt = Date.now();

    const slug = safeSlug(options.outputName || options.topic);
    const generated = await generateCarouselResearchArtifact({
      topic: options.topic,
      templateId: options.templateId,
      outputName: slug,
      language: options.language,
    });

    const aiImageCount = generated.artifact.content.slides
      .filter((slide) => slide.slide_type !== 'cta').length;
    job.stage = 'Gerando imagens e montando slides';
    job.message = `O roteiro está pronto. A OpenAI vai gerar ${aiImageCount} imagens; o slide final de CTA usa um fundo criado pelo próprio motor.`;
    job.updatedAt = Date.now();

    await generateSlideshowV2([
      '--image-model',
      'openai',
      '--template',
      options.templateId,
      '--output-name',
      slug,
      '--research-file',
      generated.artifactPath,
    ]);

    const metadataPath = path.join(generated.outputFolder, 'metadata.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    const slideCount = Number(metadata.template_slide_count || metadata.slides?.length || 0);
    const previewUrl = `/output/carousels/${encodeURIComponent(slug)}/preview.html`;
    const slides = Array.from({ length: slideCount }, (_, index) => ({
      number: index + 1,
      url: `/output/carousels/${encodeURIComponent(slug)}/slide_${index + 1}.jpg`,
    }));

    job.status = 'completed';
    job.stage = 'Pronto';
    job.message = 'Seu carrossel foi criado.';
    job.result = {
      topic: metadata.topic,
      hook: metadata.hook,
      caption: metadata.caption,
      hashtags: metadata.hashtags || [],
      slideCount,
      outputName: slug,
      previewUrl,
      slides,
    };
    job.updatedAt = Date.now();
  } catch (error) {
    job.status = 'failed';
    job.stage = 'Não foi possível concluir';
    job.message = error.message || 'Ocorreu um erro durante a geração.';
    job.error = error.message || String(error);
    job.updatedAt = Date.now();
    console.error(`[job ${job.id}] ${error.stack || error.message}`);
  } finally {
    if (previousQuality === undefined) {
      delete process.env.OPENAI_IMAGE_QUALITY;
    } else {
      process.env.OPENAI_IMAGE_QUALITY = previousQuality;
    }
    activeJobId = null;
    pruneJobs();
  }
}

function serveStaticFile(response, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Não encontrado.');
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.txt': 'text/plain; charset=utf-8',
    '.mp4': 'video/mp4',
  };

  response.writeHead(200, {
    'Content-Type': mimeTypes[extension] || 'application/octet-stream',
    'Cache-Control': extension === '.html' ? 'no-store' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(filePath).pipe(response);
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url || '/', 'http://localhost');
  const pathname = requestUrl.pathname;

  if (request.method === 'GET' && pathname === '/api/health') {
    return sendJson(response, 200, {
      ok: true,
      openAiConfigured: Boolean(process.env.OPENAI_API_KEY),
      textModel: process.env.OPENAI_TEXT_MODEL || 'gpt-6-luna',
      imageModel: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.6-flare',
      hasActiveJob: Boolean(activeJobId),
    });
  }

  if (request.method === 'GET' && pathname === '/api/templates') {
    try {
      const registry = JSON.parse(fs.readFileSync(path.join(PROMPTS_DIR, 'carousel-templates.json'), 'utf8'));
      return sendJson(response, 200, {
        templates: (registry.templates || []).map((template) => ({
          id: template.id,
          label: template.label,
          description: template.description,
          slideCount: template.slide_count || registry.defaults?.slide_count || 7,
        })),
      });
    } catch (error) {
      return sendJson(response, 500, { error: `Não foi possível carregar os modelos: ${error.message}` });
    }
  }

  if (request.method === 'POST' && pathname === '/api/carousels') {
    if (!process.env.OPENAI_API_KEY) {
      return sendJson(response, 503, {
        error: 'A chave OPENAI_API_KEY ainda não está configurada nos segredos do GitHub Codespaces.',
      });
    }

    if (activeJobId) {
      return sendJson(response, 409, {
        error: 'Já existe uma geração em andamento. Aguarde ela terminar antes de iniciar outra.',
      });
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }

    const topic = String(body.topic || '').trim();
    const templateId = String(body.templateId || 'comparison-list');
    const language = String(body.language || 'Português brasileiro');
    const quality = ['low', 'medium', 'high'].includes(body.quality) ? body.quality : 'medium';
    const outputName = safeSlug(body.outputName || topic);

    if (topic.length < 5 || topic.length > 500) {
      return sendJson(response, 400, { error: 'Digite um tema com entre 5 e 500 caracteres.' });
    }

    const id = randomUUID();
    const job = {
      id,
      status: 'queued',
      stage: 'Na fila',
      message: 'Sua solicitação foi recebida.',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      result: null,
      error: null,
    };
    jobs.set(id, job);

    void runCarouselJob(job, { topic, templateId, language, quality, outputName });
    return sendJson(response, 202, { job: getJobView(job) });
  }

  if (request.method === 'GET' && pathname.startsWith('/api/jobs/')) {
    const id = pathname.slice('/api/jobs/'.length);
    const job = jobs.get(id);
    if (!job) {
      return sendJson(response, 404, { error: 'Geração não encontrada ou expirada.' });
    }
    return sendJson(response, 200, { job: getJobView(job) });
  }

  if (request.method === 'GET' && pathname.startsWith('/output/')) {
    let relativePath;
    try {
      relativePath = decodeURIComponent(pathname.slice('/output/'.length));
    } catch {
      response.writeHead(400);
      response.end();
      return;
    }

    const filePath = path.resolve(OUTPUT_DIR, relativePath);
    const relative = path.relative(OUTPUT_DIR, filePath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      response.writeHead(403);
      response.end('Acesso negado.');
      return;
    }
    return serveStaticFile(response, filePath);
  }

  if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    return serveStaticFile(response, path.join(PUBLIC_DIR, 'index.html'));
  }

  if (request.method === 'GET' && pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }

  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Rota não encontrada.');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('II Content Engine');
  console.log(`Interface disponível em http://localhost:${PORT}`);
  console.log(`OpenAI API key: ${process.env.OPENAI_API_KEY ? 'configured' : 'missing'}`);
  console.log('');
});

function shutdown(signal) {
  console.log(`Recebido ${signal}; encerrando o servidor.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
