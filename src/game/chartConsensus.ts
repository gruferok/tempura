import { DEFAULT_LAYOUTS, noteEnd, sortNotes, validateChart, validateKeys } from './chart';
import type { Chart, ConsensusOptions, ConsensusResult, Note } from './types';

interface TaggedNote {
  sourceIdx: number;
  time: number;
  mappedLane: number;
  duration: number;
  isHold: boolean;
}

/**
 * Computes a consensus / averaged beatmap from 2 or more charts on the same track.
 * - Remaps lanes proportionally if input charts have different lane counts.
 * - Clusters notes within `mergeWindowMs` (default 40ms).
 * - Retains clusters supported by at least `minAgreement` distinct source charts.
 * - Averages onset timestamps, votes for consensus lane (avoiding collisions),
 *   and averages Hold durations when the majority of cluster votes are Holds.
 */
export function averageCharts(
  charts: Chart[],
  options: ConsensusOptions = {}
): ConsensusResult {
  if (charts.length < 2) {
    throw new Error('Для усреднения выберите минимум 2 разметки.');
  }

  const base = charts[0];
  for (let i = 0; i < charts.length; i++) {
    validateChart(charts[i]);
    if (Math.abs(charts[i].track.duration - base.track.duration) > 0.25) {
      throw new Error('Выбранные карты имеют разную длительность трека.');
    }
  }

  const targetKeys = options.targetKeys
    ? [...options.targetKeys]
    : [...(DEFAULT_LAYOUTS[base.lanes] ?? base.keys)];
  validateKeys(targetKeys);
  const targetLanes = targetKeys.length;

  const mergeWindowMs = Math.max(10, Math.min(120, options.mergeWindowMs ?? 40));
  const mergeWindowSec = mergeWindowMs / 1000;
  const holdThresholdSec = Math.max(0.08, Math.min(0.4, (options.holdThresholdMs ?? 150) / 1000));
  const minAgreement = Math.max(
    1,
    Math.min(charts.length, options.minAgreement ?? Math.ceil(charts.length / 2))
  );

  // Collect all notes tagged by source chart index and mapped onto targetLanes
  const tagged: TaggedNote[] = [];
  for (let srcIdx = 0; srcIdx < charts.length; srcIdx++) {
    const c = charts[srcIdx];
    for (const n of c.notes) {
      const mappedLane =
        c.lanes === targetLanes
          ? n.lane
          : targetLanes === 1
            ? 0
            : Math.round((n.lane / Math.max(1, c.lanes - 1)) * (targetLanes - 1));
      tagged.push({
        sourceIdx: srcIdx,
        time: n.time,
        mappedLane: Math.max(0, Math.min(targetLanes - 1, mappedLane)),
        duration: n.type === 'Hold' ? n.duration : 0,
        isHold: n.type === 'Hold',
      });
    }
  }

  tagged.sort((a, b) => a.time - b.time || a.sourceIdx - b.sourceIdx);

  // Temporal clustering: group notes within mergeWindowSec of cluster anchor
  const clusters: TaggedNote[][] = [];
  for (const item of tagged) {
    const lastCluster = clusters[clusters.length - 1];
    if (lastCluster && item.time - lastCluster[0].time <= mergeWindowSec) {
      lastCluster.push(item);
    } else {
      clusters.push([item]);
    }
  }

  const laneLastEnd = new Array<number>(targetLanes).fill(-1);
  const mergedNotes: Note[] = [];
  let spreadSumMs = 0;
  let keptClusters = 0;
  let holdCount = 0;

  for (const cluster of clusters) {
    // Count distinct source charts contributing to this temporal window
    const sourcesPresent = new Set<number>();
    for (const item of cluster) sourcesPresent.add(item.sourceIdx);
    if (sourcesPresent.size < minAgreement) continue;

    keptClusters++;

    // Average timestamp across one representative note per source (or all notes in cluster)
    let timeSum = 0;
    let minT = Infinity;
    let maxT = -Infinity;
    let holdVotes = 0;
    let holdDurSum = 0;
    const laneVotes = new Array<number>(targetLanes).fill(0);

    for (const item of cluster) {
      timeSum += item.time;
      if (item.time < minT) minT = item.time;
      if (item.time > maxT) maxT = item.time;
      laneVotes[item.mappedLane] += 1;
      if (item.isHold) {
        holdVotes++;
        holdDurSum += item.duration;
      }
    }

    const avgTime = Math.max(
      0,
      Math.min(base.track.duration - 0.05, Math.round((timeSum / cluster.length) * 10000) / 10000)
    );
    spreadSumMs += (maxT - minT) * 1000;

    // Select best available lane by highest votes, falling back to nearest non-overlapping lane
    const rankedLanes = Array.from({ length: targetLanes }, (_, l) => l).sort(
      (a, b) => laneVotes[b] - laneVotes[a] || a - b
    );

    let chosenLane = -1;
    for (const candidate of rankedLanes) {
      if (avgTime > laneLastEnd[candidate] + 0.045) {
        chosenLane = candidate;
        break;
      }
    }
    if (chosenLane === -1) continue;

    const avgHoldDur = holdVotes > 0 ? holdDurSum / holdVotes : 0;
    const shouldBeHold = holdVotes >= Math.ceil(cluster.length / 2) && avgHoldDur > holdThresholdSec;

    if (shouldBeHold) {
      const clampedDur = Math.min(
        Math.round(avgHoldDur * 1000) / 1000,
        Math.max(0, base.track.duration - avgTime - 0.03)
      );
      if (clampedDur > holdThresholdSec) {
        mergedNotes.push({
          time: avgTime,
          lane: chosenLane,
          duration: clampedDur,
          type: 'Hold',
        });
        laneLastEnd[chosenLane] = avgTime + clampedDur;
        holdCount++;
      } else {
        mergedNotes.push({ time: avgTime, lane: chosenLane, duration: 0, type: 'Tap' });
        laneLastEnd[chosenLane] = avgTime;
      }
    } else {
      mergedNotes.push({ time: avgTime, lane: chosenLane, duration: 0, type: 'Tap' });
      laneLastEnd[chosenLane] = avgTime;
    }
  }

  // Final safety pass: ensure no Hold overlaps a subsequent note on the same lane
  const sorted = sortNotes(mergedNotes);
  const safeNotes: Note[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let note = sorted[i];
    if (note.type === 'Hold') {
      let nextOnLane: Note | undefined;
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].lane === note.lane && sorted[j].time > note.time + 1e-6) {
          nextOnLane = sorted[j];
          break;
        }
      }
      if (nextOnLane && noteEnd(note) > nextOnLane.time - 0.025) {
        const trimmed = Math.max(0, nextOnLane.time - note.time - 0.025);
        note =
          trimmed > holdThresholdSec
            ? { ...note, duration: Math.round(trimmed * 1000) / 1000 }
            : { time: note.time, lane: note.lane, duration: 0, type: 'Tap' };
      }
    }
    safeNotes.push(note);
  }

  const avgTimingSpreadMs =
    keptClusters > 0 ? Math.round((spreadSumMs / keptClusters) * 10) / 10 : 0;
  const consensusRatio =
    clusters.length > 0 ? Math.round((keptClusters / clusters.length) * 1000) / 1000 : 0;

  const resultChart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track: base.track,
    lanes: targetLanes,
    keys: targetKeys,
    notes: safeNotes,
    metadata: {
      generated_by: 'tempura-consensus-v1',
      auto_quantized: true,
      human_reviewed: false,
      created_utc: new Date().toISOString(),
      consensus: {
        source_count: charts.length,
        merge_window_ms: mergeWindowMs,
        min_agreement: minAgreement,
        consensus_ratio: consensusRatio,
        avg_spread_ms: avgTimingSpreadMs,
      },
      note: `Усреднение ${charts.length} разметок (окно ±${mergeWindowMs}ms, кворум ${minAgreement}/${charts.length}).`,
    },
  };
  validateChart(resultChart);

  return {
    chart: resultChart,
    inputCount: charts.length,
    totalRawNotes: tagged.length,
    clusterCount: clusters.length,
    keptNotes: safeNotes.length,
    consensusRatio,
    avgTimingSpreadMs,
    holdCount,
  };
}
