import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models';
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import { DEEPSEEK_MODELS } from '@earendil-works/pi-ai/providers/deepseek.models';

const bundled = { openai: OPENAI_MODELS, anthropic: ANTHROPIC_MODELS, deepseek: DEEPSEEK_MODELS };
const PUBLIC_CATALOG = 'https://models.dev/api.json';
const DAY = 86400000;
const positive = n => Number.isSafeInteger(n) && n > 0;
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;

// Match exact wire IDs, including explicitly qualified IDs. Never guess limits from a family name.
export function resolveMetadata(row, providerId, catalog) {
  const modelId = row.modelId || '';
  const slash = modelId.indexOf('/');
  const owner = row.owner || providerId;
  const vendor = slash > 0 ? modelId.slice(0, slash) : owner;
  const id = slash > 0 ? modelId.slice(slash + 1) : modelId;
  const knownVendor = own(bundled, vendor);
  const matches = Object.entries(bundled).filter(([, models]) => own(models, id));
  const sdkOwner = knownVendor ? vendor : (slash < 0 && matches.length === 1 ? matches[0][0] : undefined);
  const sdk = own(own(bundled, sdkOwner), id);
  const catalogOwner = own(catalog, vendor)?.models && own(own(catalog, vendor).models, id) ? vendor : sdkOwner;
  const ref = own(own(catalog, catalogOwner)?.models, id);
  const result = { ...row, displayName: row.displayName && row.displayName !== modelId ? row.displayName : ref?.name || sdk?.name || modelId };
  for (const [field, reference, fallback] of [['contextWindow', ref?.limit?.context, 128000], ['maxTokens', ref?.limit?.output, 8192]]) {
    const [value, source] = positive(row[field]) ? [row[field], 'provider'] : positive(reference) ? [reference, 'models.dev'] : positive(sdk?.[field]) ? [sdk[field], 'pi-sdk'] : [fallback, 'default'];
    result[field] = value;
    result[field + 'Source'] = source;
  }
  result.reasoning = row.reasoning ?? ref?.reasoning ?? sdk?.reasoning ?? false;
  // Keep only wire effort aliases, never the catalog vendor's URL, auth, headers, or pricing.
  if (sdk?.thinkingLevelMap) result.thinkingLevelMap = sdk.thinkingLevelMap;
  return result;
}

function scope(settings, key) {
  const { providerId, baseUrl, apiStyle } = settings.model;
  return createHash('sha256').update(JSON.stringify([providerId, baseUrl, apiStyle, key])).digest('hex');
}

export class ModelMetadata {
  constructor(dir) {
    this.file = dir && path.join(dir, 'model-metadata.json');
    this.rows = new Map();
    this.retryAfter = 0;
    if (this.file) try {
      const entries = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [key, data] of entries.slice(-32)) if (Array.isArray(data)) this.rows.set(key, data);
    } catch { /* Rebuild a missing/invalid optional cache from discovery. */ }
  }

  async refresh(fetchImpl = fetch) {
    if (this.pending) return this.pending;
    if (Date.now() < this.retryAfter) return;
    this.pending = (async () => {
      try {
        const response = await fetchImpl(PUBLIC_CATALOG, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error('catalog unavailable');
        const data = await response.json();
        if (!data?.openai?.models) throw new Error('invalid catalog');
        this.catalog = data;
        this.retryAfter = Date.now() + DAY;
      } catch { this.retryAfter = Date.now() + 60000; }
      finally { this.pending = null; }
    })();
    return this.pending;
  }

  async enrich(settings, key, rows, fetchImpl) {
    await this.refresh(fetchImpl);
    const id = scope(settings, key);
    const previous = new Map((this.rows.get(id) || []).map(r => [r.modelId, r]));
    const models = rows.map(row => {
      const info = resolveMetadata(row, settings.model.providerId, this.catalog);
      const old = previous.get(row.modelId);
      // A failed public refresh should not replace previously known catalog limits with defaults.
      if (!this.catalog && old) for (const f of ['contextWindow', 'maxTokens']) {
        if (info[f+'Source'] !== 'provider' && old[f+'Source'] === 'models.dev') { info[f] = old[f]; info[f+'Source'] = old[f+'Source']; }
      }
      return info;
    });
    this.rows.delete(id); this.rows.set(id, models);
    if (this.rows.size > 32) this.rows.delete(this.rows.keys().next().value);
    if (this.file) try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify([...this.rows]), {mode: 0o600});
      fs.renameSync(this.file + '.tmp', this.file);
    } catch { /* Cache write failures must not disable chat. */ }
    return models;
  }

  selected(settings, key) {
    const modelId = settings.model.modelId;
    return this.rows.get(scope(settings, key))?.find(r => r.modelId === modelId)
      || resolveMetadata({modelId}, settings.model.providerId, this.catalog);
  }
}
