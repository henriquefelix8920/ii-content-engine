import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSpendWithinLimit,
  estimateOpenAITextCost,
  recordApiSpend,
} from '../shared/api-spend-tracker.js';
import { CAROUSELS_DIR, PROMPTS_DIR } from '../core/paths.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REGISTRY_PATH = path.join(PROMPTS_DIR, 'carousel-templates.json');

function readTemplateRegistry() {
  const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  if (!Array.isArray(registry.templates) || registry.templates.length === 0) {
    throw new Error('The carousel template registry is empty. Check prompts/carousel-templates.json.');
  }
  return registry;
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

function buildSchema(slideCount) {
  const slideSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['slide_number', 'slide_type', 'image_source', 'image_prompt', 'text_overlay', 'text_position'],
    properties: {
      slide_number: { type: 'integer' },
      slide_type: { type: 'string' },
      image_source: { type: 'string', enum: ['ai'] },
      image_prompt: { type: 'string' },
      text_overlay: { type: 'string' },
      text_position: { type: 'string', enum: ['top', 'center', 'bottom-safe'] },
    },
  };

  return {
    type: 'object',
    additionalProperties: false,
    required: ['research', 'content'],
    properties: {
      research: {
        type: 'object',
        additionalProperties: false,
        required: ['summary', 'sources', 'format_notes'],
        properties: {
          summary: { type: 'array', items: { type: 'string' } },
          sources: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['label', 'url'],
              properties: {
                label: { type: 'string' },
                url: { type: 'string' },
              },
            },
          },
          format_notes: { type: 'array', items: { type: 'string' } },
        },
      },
      content: {
        type: 'object',
        additionalProperties: false,
        required: ['template_id', 'template_label', 'topic', 'hook', 'caption', 'hashtags', 'slides'],
        properties: {
          template_id: { type: 'string' },
          template_label: { type: 'string' },
          topic: { type: 'string' },
          hook: { type: 'string' },
          caption: { type: 'string', minLength: 2100, maxLength: 2200 },
          hashtags: {
            type: 'array',
            minItems: 5,
            maxItems: 5,
            items: { type: 'string' },
          },
          slides: {
            type: 'array',
            minItems: slideCount,
            maxItems: slideCount,
            items: slideSchema,
          },
        },
      },
    },
  };
}

function extractOutputText(response) {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text;
  }

  for (const item of response.output || []) {
    if (item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part.type === 'refusal') {
        throw new Error(`OpenAI refused the content request: ${part.refusal || 'request refused'}`);
      }
      if (part.type === 'output_text' && typeof part.text === 'string') {
        return part.text;
      }
    }
  }

  throw new Error(
    `OpenAI returned no structured text (status: ${response.status || 'unknown'}).`
  );
}

function validateArtifact(artifact, slideCount, template, topic) {
  if (!artifact || typeof artifact !== 'object' || !artifact.content || !artifact.research) {
    throw new Error('OpenAI returned an incomplete carousel artifact.');
  }

  const content = artifact.content;
  if (!Array.isArray(content.slides) || content.slides.length !== slideCount) {
    throw new Error(`The generated carousel must contain exactly ${slideCount} slides.`);
  }

  for (let index = 0; index < content.slides.length; index += 1) {
    const slide = content.slides[index];
    if (!slide.image_prompt?.trim() || !slide.text_overlay?.trim()) {
      throw new Error(`Slide ${index + 1} is missing an image prompt or text overlay.`);
    }
    slide.slide_number = index + 1;
    slide.image_source = 'ai';
    if (index === 0) {
      slide.slide_type = 'hook';
    } else if (index === content.slides.length - 1) {
      slide.slide_type = 'cta';
    } else if (slide.slide_type === 'cta') {
      slide.slide_type = 'key_point';
    }
  }

  content.template_id = template.id;
  content.template_label = template.label;
  content.topic = topic;
  content.hashtags = (content.hashtags || []).map((tag) => String(tag).replace(/^#/, '').trim()).filter(Boolean).slice(0, 5);
  while (content.hashtags.length < 4) {
    content.hashtags.push('conteudo');
  }
  if (!content.hashtags.some((tag) => tag.toLowerCase() === 'pomapp')) {
    content.hashtags.push('pomapp');
  } else {
    content.hashtags = content.hashtags.filter((tag) => tag.toLowerCase() !== 'pomapp').slice(0, 4);
    content.hashtags.push('pomapp');
  }

  if (content.hashtags.length > 5) {
    content.hashtags = content.hashtags.slice(0, 4).concat('pomapp');
  }

  return artifact;
}

export async function generateCarouselResearchArtifact({
  topic,
  templateId = 'comparison-list',
  outputName,
  language = 'Português brasileiro',
} = {}) {
  const cleanTopic = String(topic || '').trim();
  if (cleanTopic.length < 5 || cleanTopic.length > 500) {
    throw new Error('Informe um tema com pelo menos 5 e no máximo 500 caracteres.');
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY não está configurada no ambiente do Codespaces.');
  }

  const registry = readTemplateRegistry();
  const template = registry.templates.find((item) => item.id === templateId);
  if (!template) {
    throw new Error(`Modelo de carrossel desconhecido: ${templateId}.`);
  }

  const slideCount = Number(template.slide_count || registry.defaults?.slide_count || 7);
  if (!Number.isInteger(slideCount) || slideCount < 3 || slideCount > 12) {
    throw new Error(`Quantidade de slides inválida no modelo ${template.id}.`);
  }

  const model = process.env.OPENAI_TEXT_MODEL || 'gpt-6-luna';
  const maxOutputTokens = Math.max(
    2000,
    Math.min(12000, Number(process.env.OPENAI_TEXT_MAX_OUTPUT_TOKENS) || 6500)
  );
  const reserveUsd = Number(process.env.OPENAI_TEXT_SPEND_RESERVE_USD || 0);
  if (!Number.isFinite(reserveUsd) || reserveUsd < 0) {
    throw new Error('OPENAI_TEXT_SPEND_RESERVE_USD precisa ser um número não negativo.');
  }

  assertSpendWithinLimit({
    provider: 'openai',
    operation: 'responses.create',
    model,
    projectedCostUsd: reserveUsd,
  });

  const systemPrompt = [
    'Você é um estrategista editorial e roteirista de carrosséis para redes sociais.',
    `Escreva todo o conteúdo textual em ${language}.`,
    `Crie um carrossel completo de exatamente ${slideCount} slides usando o modelo "${template.label}".`,
    `Descrição do modelo: ${template.description}`,
    `Direção visual: ${template.image_style || registry.defaults?.image_style || 'visual editorial consistente'}`,
    `Direção dos textos: ${template.overlay_style || registry.defaults?.overlay_style || 'textos curtos e legíveis'}`,
    'O primeiro slide deve ter slide_type exatamente "hook" e o último deve ter slide_type exatamente "cta".',
    'A primeira tela precisa funcionar como gancho e a última como CTA natural.',
    'Cada slide deve apresentar uma única ideia. Use frases de overlay curtas, concretas e fáceis de ler em celular.',
    'Escreva image_prompt em inglês, com descrição visual específica, vertical 9:16, sem palavras ou letras dentro da imagem.',
    'Evite dados numéricos, estatísticas, datas, citações ou afirmações específicas que você não possa sustentar.',
    'Nunca invente fontes ou URLs. Deixe research.sources vazio quando não houver fonte real fornecida pelo usuário.',
    'Em assuntos que possam ter mudado recentemente, sinalize a necessidade de checagem humana em research.format_notes.',
    'Escreva uma legenda natural, específica para este tema e idioma, entre 2100 e 2200 caracteres. Não use frases genéricas nem repita ideias só para preencher espaço.',
    'Use palavras-chave do tema de forma natural. Use exatamente cinco hashtags sem o símbolo #; inclua pomapp como a última.',
    'Não inclua markdown, comentários nem texto fora do JSON estruturado.',
  ].join('\n');

  const userPrompt = [
    `Tema do carrossel: ${cleanTopic}`,
    'Produza uma estrutura pronta para renderização.',
    'Ajuste a profundidade ao tema. Não repita a mesma informação em slides diferentes.',
    'Use exemplos específicos quando forem seguros, sem inventar fatos.',
  ].join('\n');

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      reasoning: { effort: process.env.OPENAI_TEXT_REASONING_EFFORT || 'none' },
      max_output_tokens: maxOutputTokens,
      input: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'carousel_artifact',
          strict: true,
          schema: buildSchema(slideCount),
        },
      },
    }),
  });

  const responseText = await response.text();
  let data;
  try {
    data = JSON.parse(responseText);
  } catch {
    throw new Error(`OpenAI Responses API respondeu com HTTP ${response.status} e conteúdo não-JSON.`);
  }

  if (!response.ok) {
    throw new Error(`OpenAI Responses API erro ${response.status}: ${data?.error?.message || responseText.slice(0, 800)}`);
  }

  const outputText = extractOutputText(data);
  let artifact;
  try {
    artifact = JSON.parse(outputText);
  } catch {
    throw new Error('A resposta estruturada da OpenAI não pôde ser interpretada como JSON.');
  }

  artifact = validateArtifact(artifact, slideCount, template, cleanTopic);

  const usage = data.usage || {};
  const actualCostUsd = estimateOpenAITextCost({ model: data.model || model, usage });
  recordApiSpend({
    provider: 'openai',
    operation: 'responses.create',
    model: data.model || model,
    costUsd: actualCostUsd ?? 0,
    estimatedCostUsd: actualCostUsd,
    metadata: {
      input_tokens: Number(usage.input_tokens) || 0,
      output_tokens: Number(usage.output_tokens) || 0,
      total_tokens: Number(usage.total_tokens) || 0,
      template_id: template.id,
      slide_count: slideCount,
    },
  });

  const slug = safeSlug(outputName || cleanTopic);
  const outputFolder = path.join(CAROUSELS_DIR, slug);
  fs.mkdirSync(outputFolder, { recursive: true });
  const artifactPath = path.join(outputFolder, 'research.json');
  fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2), 'utf8');

  return {
    artifact,
    artifactPath,
    outputFolder,
    template,
    model: data.model || model,
    usage,
    costUsd: actualCostUsd,
  };
}
