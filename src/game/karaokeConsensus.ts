import { sortKaraokeNotes, validateKaraokeChart } from './karaokePitch';
import type { KaraokeChart, KaraokeConsensusResult, KaraokeNote } from './types';

interface TaggedKaraokeNote {
  sourceIdx: number;
  note: KaraokeNote;
}

export interface KaraokeConsensusOptions {
  mergeWindowMs?: number;
  minAgreement?: number;
}

/**
 * Multi-take Karaoke Consensus Averaging:
 * Clusters vocal phrases within `mergeWindowMs`, keeps clusters reaching `minAgreement` quorum,
 * computes mean onset/duration, median MIDI pitch, majority Golden flag, and representative lyric,
 * then resolves any slight overlaps cleanly.
 */
export function averageKaraokeCharts(
  charts: KaraokeChart[],
  options: KaraokeConsensusOptions = {}
): KaraokeConsensusResult {
  if (charts.length === 0) {
    throw new Error('Выберите хотя бы 1 вокальную партию для усреднения.');
  }
  const mergeWindowSec = Math.max(0.03, Math.min(0.4, (options.mergeWindowMs ?? 120) / 1000));
  const minAgreement = Math.max(1, Math.min(charts.length, options.minAgreement ?? Math.min(2, charts.length)));

  const tagged: TaggedKaraokeNote[] = [];
  for (let s = 0; s < charts.length; s++) {
    validateKaraokeChart(charts[s]);
    for (const n of charts[s].notes) {
      tagged.push({ sourceIdx: s, note: n });
    }
  }
  tagged.sort((a, b) => a.note.time - b.note.time);

  const clusters: TaggedKaraokeNote[][] = [];
  for (const item of tagged) {
    const last = clusters[clusters.length - 1];
    if (!last) {
      clusters.push([item]);
      continue;
    }
    const anchor = last[0].note.time;
    const sameSource = last.some((x) => x.sourceIdx === item.sourceIdx);
    if (!sameSource && Math.abs(item.note.time - anchor) <= mergeWindowSec) {
      last.push(item);
    } else {
      clusters.push([item]);
    }
  }

  let spreadSumMs = 0;
  let spreadCount = 0;
  const mergedNotes: KaraokeNote[] = [];

  for (const cluster of clusters) {
    const uniqueSources = new Set(cluster.map((x) => x.sourceIdx));
    if (uniqueSources.size < minAgreement) continue;

    const times = cluster.map((x) => x.note.time);
    const meanTime = times.reduce((a, b) => a + b, 0) / times.length;
    const meanDur = cluster.reduce((a, b) => a + b.note.duration, 0) / cluster.length;

    const sortedPitches = cluster.map((x) => x.note.midi).sort((a, b) => a - b);
    const medianMidi = Math.round(sortedPitches[Math.floor(sortedPitches.length / 2)]);

    const goldenVotes = cluster.filter((x) => x.note.isGolden).length;
    const isGolden = goldenVotes >= Math.ceil(cluster.length / 2);

    // Pick shortest non-empty informative lyric (or first)
    const lyricCounts = new Map<string, number>();
    for (const x of cluster) {
      const l = (x.note.lyric || '').trim();
      if (l) lyricCounts.set(l, (lyricCounts.get(l) ?? 0) + 1);
    }
    let bestLyric = cluster[0].note.lyric || 'Ла';
    let bestVotes = -1;
    for (const [l, c] of lyricCounts) {
      if (c > bestVotes) {
        bestVotes = c;
        bestLyric = l;
      }
    }

    if (times.length > 1) {
      const spread = (Math.max(...times) - Math.min(...times)) * 1000;
      spreadSumMs += spread;
      spreadCount++;
    }

    mergedNotes.push({
      time: Math.round(meanTime * 1000) / 1000,
      duration: Math.round(Math.max(0.12, meanDur) * 1000) / 1000,
      midi: Math.max(36, Math.min(84, medianMidi)),
      lyric: bestLyric,
      isGolden,
    });
  }

  // Resolve sequential overlaps cleanly
  const sorted = sortKaraokeNotes(mergedNotes);
  const resolved: KaraokeNote[] = [];
  for (const cur of sorted) {
    const prev = resolved[resolved.length - 1];
    if (prev && prev.time + prev.duration > cur.time - 0.015) {
      const clampedPrevDur = cur.time - prev.time - 0.015;
      if (clampedPrevDur >= 0.08) {
        prev.duration = Math.round(clampedPrevDur * 1000) / 1000;
      }
    }
    resolved.push({ ...cur });
  }

  const base = charts[0];
  const avgTimingSpreadMs = spreadCount > 0 ? Math.round((spreadSumMs / spreadCount) * 10) / 10 : 0;
  const consensusRatio =
    clusters.length > 0 ? Math.round((resolved.length / clusters.length) * 1000) / 1000 : 1;

  const chart: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track: base.track,
    notes: resolved,
    metadata: {
      generated_by: 'tempura-karaoke-consensus-v1',
      octave_free: base.metadata.octave_free ?? true,
      transpose_semitones: base.metadata.transpose_semitones ?? 0,
      created_utc: new Date().toISOString(),
      consensus: {
        source_count: charts.length,
        merge_window_ms: Math.round(mergeWindowSec * 1000),
        min_agreement: minAgreement,
        consensus_ratio: consensusRatio,
        avg_spread_ms: avgTimingSpreadMs,
      },
      note: `Вокальный консенсус ${charts.length} дублей (кворум ${minAgreement}/${charts.length}, ±${Math.round(
        mergeWindowSec * 1000
      )}ms).`,
    },
  };
  validateKaraokeChart(chart);

  return {
    chart,
    inputCount: charts.length,
    totalRawNotes: tagged.length,
    clusterCount: clusters.length,
    keptNotes: resolved.length,
    consensusRatio,
    avgTimingSpreadMs,
  };
}
