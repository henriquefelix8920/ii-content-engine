import { readApiSpendSummary } from '../shared/api-spend-tracker.js';

function formatUsd(value) {
  return `$${Number(value || 0).toFixed(4)}`;
}

function parseArgs(argv = process.argv.slice(2)) {
  return {
    asJson: argv.includes('--json'),
  };
}

function printBucket(title, bucket = {}, limit = 10) {
  const entries = Object.entries(bucket)
    .sort((a, b) => (b[1]?.usd || 0) - (a[1]?.usd || 0))
    .slice(0, limit);

  console.log(title);
  if (entries.length === 0) {
    console.log('  none');
    return;
  }

  for (const [key, value] of entries) {
    console.log(`  ${key}: ${formatUsd(value.usd)} across ${value.request_count} request(s)`);
  }
}

function main() {
  const args = parseArgs();
  const summary = readApiSpendSummary();

  if (args.asJson) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const providers = [
    { name: 'xAI', data: summary.providers?.xai || {}, config: summary.config?.xai || {} },
    { name: 'OpenAI', data: summary.providers?.openai || {}, config: summary.config?.openai || {} },
  ];
  const monthKey = new Date().toISOString().slice(0, 7);
  const dayKey = new Date().toISOString().slice(0, 10);

  console.log('API Spend Report');
  console.log(`Summary: ${summary.tracker_paths?.summary}`);
  console.log(`Events: ${summary.tracker_paths?.events}`);
  console.log('');

  for (const provider of providers) {
    console.log(`${provider.name} lifetime: ${formatUsd(provider.data.lifetime_usd)}`);
    console.log(`${provider.name} ${monthKey}: ${formatUsd(provider.data.by_month?.[monthKey]?.usd || 0)}`);
    console.log(`${provider.name} ${dayKey}: ${formatUsd(provider.data.by_day?.[dayKey]?.usd || 0)}`);
    console.log(`Scope: ${provider.config.scope || 'monthly'}`);
    console.log(`Budget: ${provider.config.budgetUsd == null ? 'unset' : formatUsd(provider.config.budgetUsd)}`);
    console.log(`Cap: ${provider.config.capUsd == null ? 'unset' : formatUsd(provider.config.capUsd)}`);
    console.log('');
    printBucket(`${provider.name} by operation`, provider.data.by_operation);
    console.log('');
    printBucket(`${provider.name} by model`, provider.data.by_model);
    console.log('');
  }
}

main();
