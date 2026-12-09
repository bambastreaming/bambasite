import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.resolve(__dirname, '../data/videos.json');
const CHANNEL_HANDLE = '@BambaStreaming';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'es-AR,es-419;q=0.9,es;q=0.8',
};

function parseViews(text) {
  if (!text) return 0;
  const lower = text.toLowerCase().replace(/\u00a0/g, ' ').trim();

  // Handle billions / millions / thousands (Spanish & English)
  const scaledMatch = lower.match(
    /(\d+(?:[.,]\d+)?)\s*(k|mil|thousand|m|mill[oó]n(?:es)?|million|b|billion)\b/i
  );
  if (scaledMatch) {
    const num = parseFloat(scaledMatch[1].replace(',', '.'));
    if (Number.isNaN(num)) return 0;
    const unit = scaledMatch[2].toLowerCase();
    if (unit === 'k' || unit === 'mil' || unit === 'thousand') return Math.round(num * 1_000);
    if (unit === 'm' || unit.startsWith('mill')) return Math.round(num * 1_000_000);
    if (unit === 'b' || unit === 'billion') return Math.round(num * 1_000_000_000);
  }

  // Plain integer (strip thousands separators like 6.351 or 6,351)
  const plainMatch = lower.match(/(\d[\d.,]*)/);
  if (!plainMatch) return 0;
  const digits = plainMatch[1].replace(/[.,]/g, '');
  const val = parseInt(digits, 10);
  return Number.isNaN(val) ? 0 : val;
}

function formatViewsDisplay(count) {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M vistas`;
  }
  if (count >= 1_000) {
    return `${(count / 1_000).toFixed(1).replace(/\.0$/, '')}K vistas`;
  }
  return `${count} vistas`;
}

function parseDurationSeconds(duration) {
  if (!duration || duration === 'SHORT') return 60;
  const parts = duration.split(':').map((p) => parseInt(p, 10));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function parseAgeHours(publishedText, tabIndex = 0) {
  const tieBreaker = tabIndex * 0.01;
  if (!publishedText) return 24 * 365 + tabIndex;
  const lower = publishedText.toLowerCase();

  const match = lower.match(
    /(\d+)\s*(a[ñn]os?|years?|meses|mes|months?|semanas?|sem\.?|weeks?|d[ií]as?|days?|horas?|hours?|minutos?|minutes?|min\.?|h\b)/i
  );
  if (!match) return 24 * 365 + tabIndex;

  const val = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();

  if (unit.startsWith('min')) return Math.max(0.05, val / 60) + tieBreaker;
  if (unit.startsWith('h')) return val + tieBreaker;
  if (unit.startsWith('d')) return val * 24 + tieBreaker;
  if (unit.startsWith('sem') || unit.startsWith('w')) return val * 24 * 7 + tieBreaker;
  if (unit.startsWith('mes') || unit.startsWith('mo')) return val * 24 * 30 + tieBreaker;
  if (unit.startsWith('a') || unit.startsWith('y')) return val * 24 * 365 + tieBreaker;

  return 24 * 365 + tabIndex;
}

function formatPublishedDisplay(publishedText) {
  if (!publishedText) return '';
  const lower = publishedText.toLowerCase();
  const match = lower.match(
    /(\d+)\s*(a[ñn]os?|years?|meses|mes|months?|semanas?|sem\.?|weeks?|d[ií]as?|days?|horas?|hours?|minutos?|minutes?|min\.?|h\b)/i
  );
  if (!match) return '';

  const n = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const plural = n !== 1;

  if (unit.startsWith('min')) return `Hace ${n} ${plural ? 'minutos' : 'minuto'}`;
  if (unit.startsWith('h')) return `Hace ${n} ${plural ? 'horas' : 'hora'}`;
  if (unit.startsWith('d')) return `Hace ${n} ${plural ? 'días' : 'día'}`;
  if (unit.startsWith('sem') || unit.startsWith('w')) return `Hace ${n} ${plural ? 'semanas' : 'semana'}`;
  if (unit.startsWith('mes') || unit.startsWith('mo')) return `Hace ${n} ${plural ? 'meses' : 'mes'}`;
  if (unit.startsWith('a') || unit.startsWith('y')) return `Hace ${n} ${plural ? 'años' : 'año'}`;
  return '';
}

function inferTag(title, type) {
  const upper = (title || '').toUpperCase();
  if (type === 'full') {
    if (
      upper.includes('ENTREVISTA') ||
      upper.includes('MANO A MANO') ||
      upper.includes('TESTIMONIO')
    ) {
      return 'ENTREVISTA';
    }
    return 'PROGRAMA COMPLETO';
  }
  if (upper.includes('DEBATE') || upper.includes('¿') || upper.includes('?')) {
    return 'DEBATE';
  }
  return 'CLIP VIRAL';
}

function extractDurationFromLockup(lockup) {
  const overlays = lockup?.contentImage?.thumbnailViewModel?.overlays || [];
  for (const ov of overlays) {
    const badges = ov?.thumbnailBottomOverlayViewModel?.badges || [];
    for (const b of badges) {
      const text = b?.thumbnailBadgeViewModel?.text;
      if (text && /^\d+:\d+(:\d+)?$/.test(text.trim())) {
        return text.trim();
      }
      if (text && /LIVE|EN VIVO|UPCOMING|PR[ÓO]XIMAMENTE|ESTRENO|PREMIERE/i.test(text)) {
        return text.trim().toUpperCase();
      }
    }
  }
  return '';
}

function parseTabItems(data, tabName) {
  const tabs = data?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
  const activeTab = tabs.find((t) => t?.tabRenderer?.selected)?.tabRenderer;
  const contents = activeTab?.content?.richGridRenderer?.contents || [];
  const results = [];

  contents.forEach((item, index) => {
    const content = item?.richItemRenderer?.content;
    if (!content) return;

    // 1. Modern lockupViewModel (/streams, /videos)
    if (content.lockupViewModel) {
      const l = content.lockupViewModel;
      const id = l.contentId;
      const title = l.metadata?.lockupMetadataViewModel?.title?.content?.trim();
      const duration = extractDurationFromLockup(l);

      // Skip upcoming/scheduled streams that haven't aired yet
      if (
        !id ||
        !title ||
        /UPCOMING|PR[ÓO]XIMAMENTE|ESTRENO|PREMIERE/i.test(duration)
      ) {
        return;
      }

      const rows =
        l.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
      const parts = rows.flatMap((r) => r.metadataParts || []);

      let viewsText = '';
      let publishedRaw = '';
      for (const p of parts) {
        const txt = p?.text?.content || '';
        const acc = p?.accessibilityLabel || '';
        const combined = `${txt} ${acc}`;

        if (/programado|scheduled|premieres|estreno/i.test(combined)) {
          return; // Skip scheduled future streams
        }
        if (
          /vistas?|views?|viendo|watching/i.test(acc) ||
          /vistas?|views?/i.test(txt) ||
          /^\d[\d.,]*\s*(k|m|mil)?$/i.test(txt.trim())
        ) {
          if (!viewsText) viewsText = acc || txt;
        }
        if (/hace\s+\d+|ago/i.test(acc) || /hace\s+\d+|ago/i.test(txt)) {
          publishedRaw = acc || txt;
        }
      }

      const viewsCount = parseViews(viewsText);
      const seconds = parseDurationSeconds(duration);
      const type = tabName === 'streams' || seconds >= 300 ? 'full' : 'clip';

      results.push({
        id,
        title,
        tag: inferTag(title, type),
        duration: duration || (type === 'full' ? '60:00' : '1:00'),
        type,
        viewsCount,
        viewsDisplay: formatViewsDisplay(viewsCount),
        publishedDisplay: formatPublishedDisplay(publishedRaw),
        ageHours: parseAgeHours(publishedRaw, index),
      });
      return;
    }

    // 2. Modern shortsLockupViewModel (/shorts)
    if (content.shortsLockupViewModel) {
      const s = content.shortsLockupViewModel;
      const id = s.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
      const title = s.overlayMetadata?.primaryText?.content?.trim();
      if (!id || !title) return;

      const viewsRaw =
        s.overlayMetadata?.secondRow?.metadataParts?.[0]?.text?.content ||
        s.overlayMetadata?.secondaryText?.content ||
        s.accessibilityText?.match(/([\d.,]+\s*(?:k|mil|m|millones)?\s*(?:vistas|views))/i)?.[1] ||
        '0';

      const viewsCount = parseViews(viewsRaw);

      results.push({
        id,
        title,
        tag: inferTag(title, 'clip'),
        duration: 'SHORT',
        type: 'clip',
        viewsCount,
        viewsDisplay: formatViewsDisplay(viewsCount),
        publishedDisplay: '',
        // Shorts tab doesn't include relative dates; preserve order slightly behind latest streams
        ageHours: 24 + index * 24,
      });
      return;
    }

    // 3. Legacy videoRenderer fallback
    if (content.videoRenderer) {
      const v = content.videoRenderer;
      const id = v.videoId;
      const title = v.title?.runs?.[0]?.text?.trim();
      const duration = v.lengthText?.simpleText || '';
      if (!id || !title || v.upcomingEventData) return;

      const viewsCount = parseViews(v.viewCountText?.simpleText || '');
      const publishedRaw = v.publishedTimeText?.simpleText || '';
      const seconds = parseDurationSeconds(duration);
      const type = tabName === 'streams' || seconds >= 300 ? 'full' : 'clip';

      results.push({
        id,
        title,
        tag: inferTag(title, type),
        duration: duration || (type === 'full' ? '60:00' : '1:00'),
        type,
        viewsCount,
        viewsDisplay: formatViewsDisplay(viewsCount),
        publishedDisplay: formatPublishedDisplay(publishedRaw),
        ageHours: parseAgeHours(publishedRaw, index),
      });
    }
  });

  return results;
}

async function fetchTab(tabName) {
  const url = `https://www.youtube.com/${CHANNEL_HANDLE}/${tabName}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const match = html.match(/var ytInitialData = (\{.+?\});<\/script>/);
    if (!match) throw new Error('ytInitialData not found');
    const data = JSON.parse(match[1]);
    return parseTabItems(data, tabName);
  } catch (err) {
    console.warn(`[fetch-youtube] Warning on /${tabName}:`, err.message);
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function loadExistingVideos() {
  try {
    if (fs.existsSync(DATA_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
      return Array.isArray(parsed.videos) ? parsed.videos : [];
    }
  } catch (err) {
    console.warn('[fetch-youtube] Could not read existing data/videos.json:', err.message);
  }
  return [];
}

async function main() {
  console.log(`[fetch-youtube] Syncing videos from ${CHANNEL_HANDLE}...`);

  const [streams, videos, shorts] = await Promise.all([
    fetchTab('streams'),
    fetchTab('videos'),
    fetchTab('shorts'),
  ]);

  const fetched = [...streams, ...videos, ...shorts];
  console.log(
    `[fetch-youtube] Fetched: ${streams.length} streams, ${videos.length} videos, ${shorts.length} shorts`
  );

  if (fetched.length === 0) {
    console.warn('[fetch-youtube] No videos fetched. Keeping existing data/videos.json untouched.');
    process.exit(0);
  }

  const existing = loadExistingVideos();
  const byId = new Map();

  // Seed with existing videos (preserving historical top performers)
  for (const item of existing) {
    byId.set(item.id, {
      ...item,
      ageHours: typeof item.ageHours === 'number' ? item.ageHours + 24 : 24 * 365,
    });
  }

  // Merge newly fetched items (preferring fresh metadata & highest view counts)
  for (const item of fetched) {
    const prev = byId.get(item.id);
    const mergedViews = Math.max(item.viewsCount || 0, prev?.viewsCount || 0);
    byId.set(item.id, {
      id: item.id,
      title: item.title || prev?.title || '',
      tag: item.tag || prev?.tag || 'PROGRAMA COMPLETO',
      duration: item.duration || prev?.duration || '',
      type: item.type || prev?.type || 'full',
      viewsCount: mergedViews,
      viewsDisplay: formatViewsDisplay(mergedViews),
      publishedDisplay: item.publishedDisplay || prev?.publishedDisplay || '',
      ageHours: item.ageHours,
    });
  }

  const all = Array.from(byId.values()).filter((v) => v.id && v.title);

  const fulls = all.filter((v) => v.type === 'full');
  const clips = all.filter((v) => v.type === 'clip');

  const keepIds = new Set([
    ...[...fulls].sort((a, b) => a.ageHours - b.ageHours).slice(0, 12).map((v) => v.id),
    ...[...fulls].sort((a, b) => b.viewsCount - a.viewsCount).slice(0, 12).map((v) => v.id),
    ...[...clips].sort((a, b) => a.ageHours - b.ageHours).slice(0, 12).map((v) => v.id),
    ...[...clips].sort((a, b) => b.viewsCount - a.viewsCount).slice(0, 12).map((v) => v.id),
  ]);

  const finalVideos = all
    .filter((v) => keepIds.has(v.id))
    .sort((a, b) => a.ageHours - b.ageHours);

  const output = {
    updatedAt: new Date().toISOString(),
    channel: CHANNEL_HANDLE,
    videos: finalVideos,
  };

  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`[fetch-youtube] Saved ${finalVideos.length} videos to data/videos.json`);
}

main();
