import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Music2,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { WebAudioTransport, type LoadedAudioTrack } from '../game/audioEngine';
import { LANE_COLORS, keyLabel } from '../game/chart';
import {
  addKaraokeNote,
  addRhythmNote,
  createEditorHistory,
  deleteKaraokeNote,
  deleteRhythmNote,
  pushEditorHistory,
  redoEditorHistory,
  snapTimeToBeatGrid,
  undoEditorHistory,
  updateKaraokeNote,
  updateRhythmNote,
  type EditorHistory,
} from '../game/chartEditor';
import { computeChartDifficulty } from '../game/difficulty';
import { getTrackVocalRadar } from '../game/karaokeCache';
import { computeKaraokeDifficulty, midiToNoteName } from '../game/karaokePitch';
import type { Chart, GameConfig, KaraokeChart } from '../game/types';

interface ChartTimelineEditorProps {
  workspace: 'rhythm' | 'karaoke';
  activeTrack: LoadedAudioTrack;
  config: GameConfig;
  rhythmChart: Chart;
  rhythmTitle: string;
  rhythmSavedId?: string;
  karaokeChart: KaraokeChart;
  karaokeTitle: string;
  karaokeSavedId?: string;
  onSaveRhythm: (chart: Chart, name: string, replaceSavedId?: string) => void;
  onSaveKaraoke: (chart: KaraokeChart, name: string, replaceSavedId?: string) => void;
  onPlayRhythm: (chart: Chart, title: string) => void;
  onPlayKaraoke: (chart: KaraokeChart, title: string) => void;
}

type DragState =
  | {
      kind: 'rhythm-move';
      index: number;
      startTime: number;
      startX: number;
      currentChart: Chart;
    }
  | {
      kind: 'rhythm-resize';
      index: number;
      startX: number;
      currentChart: Chart;
    }
  | {
      kind: 'karaoke-move';
      index: number;
      startTime: number;
      startMidi: number;
      startX: number;
      startY: number;
      lastPreviewMidi: number;
      currentChart: KaraokeChart;
    }
  | {
      kind: 'karaoke-resize';
      index: number;
      startX: number;
      currentChart: KaraokeChart;
    };

export function ChartTimelineEditor({
  workspace,
  activeTrack,
  config,
  rhythmChart,
  rhythmTitle,
  rhythmSavedId,
  karaokeChart,
  karaokeTitle,
  karaokeSavedId,
  onSaveRhythm,
  onSaveKaraoke,
  onPlayRhythm,
  onPlayKaraoke,
}: ChartTimelineEditorProps) {
  const [rhythmHistory, setRhythmHistory] = useState<EditorHistory<Chart>>(() =>
    createEditorHistory(rhythmChart)
  );
  const [karaokeHistory, setKaraokeHistory] = useState<EditorHistory<KaraokeChart>>(() =>
    createEditorHistory(karaokeChart)
  );
  const [rhythmName, setRhythmName] = useState(rhythmTitle);
  const [karaokeName, setKaraokeName] = useState(karaokeTitle);
  const [selectedRhythmIdx, setSelectedRhythmIdx] = useState<number | null>(null);
  const [selectedKaraokeIdx, setSelectedKaraokeIdx] = useState<number | null>(null);

  const [zoom, setZoom] = useState<number>(1.5); // 1x = whole track in ~900px or pixels/sec
  const [viewStartSec, setViewStartSec] = useState<number>(0);
  const [snapSubdiv, setSnapSubdiv] = useState<0 | 2 | 4 | 8>(4); // 0 = off, 2=1/8, 4=1/16, 8=1/32
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [saveBanner, setSaveBanner] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transportRef = useRef<WebAudioTransport | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // Sync external source selection cleanly
  const sourceSigRhythm = `${rhythmTitle}|${rhythmSavedId ?? 'auto'}|${rhythmChart.track.id}|${rhythmChart.lanes}|${rhythmChart.notes.length}`;
  useEffect(() => {
    setRhythmHistory(createEditorHistory(rhythmChart));
    setRhythmName(rhythmTitle);
    setSelectedRhythmIdx(rhythmChart.notes.length > 0 ? 0 : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceSigRhythm]);

  const sourceSigKaraoke = `${karaokeTitle}|${karaokeSavedId ?? 'auto'}|${karaokeChart.track.id}|${karaokeChart.notes.length}`;
  useEffect(() => {
    setKaraokeHistory(createEditorHistory(karaokeChart));
    setKaraokeName(karaokeTitle);
    setSelectedKaraokeIdx(karaokeChart.notes.length > 0 ? 0 : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceSigKaraoke]);

  const currentRhythm = rhythmHistory.present;
  const currentKaraoke = karaokeHistory.present;
  const duration = Math.max(4, activeTrack.spec.duration || currentRhythm.track.duration || 30);

  const visibleSpanSec = useMemo(() => {
    const base = Math.max(6, duration / Math.max(0.8, zoom));
    return Math.min(duration, base);
  }, [duration, zoom]);

  const maxViewStart = Math.max(0, duration - visibleSpanSec);
  const clampedViewStart = Math.max(0, Math.min(maxViewStart, viewStartSec));

  const vocalRadar = useMemo(
    () => (workspace === 'karaoke' ? getTrackVocalRadar(activeTrack) : null),
    [workspace, activeTrack]
  );

  const pitchBounds = useMemo(() => {
    if (currentKaraoke.notes.length === 0) return { minMidi: 48, maxMidi: 76 };
    let lo = 127;
    let hi = 0;
    for (const n of currentKaraoke.notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    return {
      minMidi: Math.max(36, lo - 4),
      maxMidi: Math.min(84, Math.max(lo + 14, hi + 4)),
    };
  }, [currentKaraoke.notes]);

  // Transport lifecycle
  useEffect(() => {
    const t = new WebAudioTransport(
      activeTrack.buffer,
      duration,
      config.volume,
      config.muted,
      config.playbackRate ?? 1.0,
      workspace === 'karaoke' && Boolean(config.karaokeVocalCut)
    );
    transportRef.current = t;
    setIsPlaying(false);
    setPlayheadSec(0);
    return () => {
      t.dispose();
      transportRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack, duration, workspace]);

  useEffect(() => {
    transportRef.current?.setVolume(config.volume, config.muted);
  }, [config.volume, config.muted]);

  useEffect(() => {
    transportRef.current?.setPlaybackRate(config.playbackRate ?? 1.0);
  }, [config.playbackRate]);

  useEffect(() => {
    transportRef.current?.setVocalCut(workspace === 'karaoke' && Boolean(config.karaokeVocalCut));
  }, [workspace, config.karaokeVocalCut]);

  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    const tick = () => {
      const t = transportRef.current;
      if (!t) return;
      const snap = t.snapshot();
      setPlayheadSec(snap.songTime);
      if (snap.songTime > clampedViewStart + visibleSpanSec * 0.92 && maxViewStart > 0) {
        setViewStartSec(Math.min(maxViewStart, snap.songTime - visibleSpanSec * 0.15));
      }
      if (snap.state === 'finished') {
        setIsPlaying(false);
      } else {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, clampedViewStart, visibleSpanSec, maxViewStart]);

  const togglePlay = useCallback(() => {
    const t = transportRef.current;
    if (!t) return;
    if (isPlaying) {
      t.pause();
      setIsPlaying(false);
    } else {
      t.ensureAudioStarted();
      t.seek(playheadSec >= duration - 0.1 ? 0 : playheadSec);
      t.play(0.08);
      setIsPlaying(true);
    }
  }, [isPlaying, playheadSec, duration]);

  const seekTo = useCallback(
    (sec: number) => {
      const target = Math.max(0, Math.min(duration, sec));
      transportRef.current?.seek(target);
      setPlayheadSec(target);
    },
    [duration]
  );

  const commitRhythm = useCallback((nextChart: Chart, nextSelected?: number | null) => {
    setRhythmHistory((h) => pushEditorHistory(h, nextChart));
    if (nextSelected !== undefined) setSelectedRhythmIdx(nextSelected);
  }, []);

  const commitKaraoke = useCallback((nextChart: KaraokeChart, nextSelected?: number | null) => {
    setKaraokeHistory((h) => pushEditorHistory(h, nextChart));
    if (nextSelected !== undefined) setSelectedKaraokeIdx(nextSelected);
  }, []);

  const handleUndo = useCallback(() => {
    if (workspace === 'rhythm') {
      setRhythmHistory((h) => undoEditorHistory(h));
      setSelectedRhythmIdx(null);
    } else {
      setKaraokeHistory((h) => undoEditorHistory(h));
      setSelectedKaraokeIdx(null);
    }
  }, [workspace]);

  const handleRedo = useCallback(() => {
    if (workspace === 'rhythm') {
      setRhythmHistory((h) => redoEditorHistory(h));
    } else {
      setKaraokeHistory((h) => redoEditorHistory(h));
    }
  }, [workspace]);

  const handleDeleteSelected = useCallback(() => {
    if (workspace === 'rhythm') {
      if (selectedRhythmIdx === null) return;
      commitRhythm(deleteRhythmNote(currentRhythm, selectedRhythmIdx), null);
    } else {
      if (selectedKaraokeIdx === null) return;
      commitKaraoke(deleteKaraokeNote(currentKaraoke, selectedKaraokeIdx), null);
    }
  }, [workspace, selectedRhythmIdx, selectedKaraokeIdx, currentRhythm, currentKaraoke, commitRhythm, commitKaraoke]);

  // Keyboard shortcuts inside Editor (ignoring input focus)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (e.code === 'Delete' || e.code === 'Backspace') {
        e.preventDefault();
        handleDeleteSelected();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, handleDeleteSelected, togglePlay]);

  const snapTime = useCallback(
    (rawSec: number) => {
      if (snapSubdiv === 0) return Math.round(Math.max(0, Math.min(duration - 0.05, rawSec)) * 1000) / 1000;
      return snapTimeToBeatGrid(
        rawSec,
        activeTrack.spec.bpm || 120,
        activeTrack.spec.leadIn ?? 0,
        snapSubdiv,
        duration - 0.05
      );
    },
    [snapSubdiv, activeTrack.spec.bpm, activeTrack.spec.leadIn, duration]
  );

  // Canvas coordinate helpers
  const PAD_LEFT = 54;
  const PAD_RIGHT = 14;
  const PAD_TOP = 24;
  const PAD_BOTTOM = 16;

  // Render Timeline Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const plotW = w - PAD_LEFT - PAD_RIGHT;
    const plotH = h - PAD_TOP - PAD_BOTTOM;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090D18';
    ctx.fillRect(0, 0, w, h);

    const timeToX = (t: number) => PAD_LEFT + ((t - clampedViewStart) / Math.max(0.1, visibleSpanSec)) * plotW;

    // 1. Acoustic RMS Waveform background
    const { rms } = activeTrack.radar;
    const midY = PAD_TOP + plotH * 0.5;
    ctx.fillStyle = 'rgba(81, 222, 209, 0.12)';
    for (let px = PAD_LEFT; px < w - PAD_RIGHT; px += 2) {
      const t = clampedViewStart + ((px - PAD_LEFT) / plotW) * visibleSpanSec;
      const idx = Math.min(rms.length - 1, Math.max(0, Math.floor(t / Math.max(0.005, activeTrack.radar.step))));
      const amp = (rms[idx] ?? 0) * (plotH * 0.42);
      ctx.fillRect(px, midY - amp, 2, amp * 2);
    }

    // 2. Beat Grid lines
    const bpm = Math.max(40, Math.min(260, activeTrack.spec.bpm || 120));
    const beatStep = 60 / bpm;
    const subStep = snapSubdiv > 0 ? beatStep / Math.max(1, snapSubdiv / 2) : beatStep;
    const leadIn = activeTrack.spec.leadIn ?? 0;
    const firstK = Math.floor((clampedViewStart - leadIn) / subStep);
    const lastK = Math.ceil((clampedViewStart + visibleSpanSec - leadIn) / subStep);
    ctx.font = '10px ui-monospace, SFMono-Regular, monospace';

    let lastLabelX = -100;
    for (let k = firstK; k <= lastK; k++) {
      const t = leadIn + k * subStep;
      if (t < clampedViewStart || t > clampedViewStart + visibleSpanSec) continue;
      const x = timeToX(t);
      const isBeat = snapSubdiv <= 2 || k % Math.max(1, snapSubdiv / 2) === 0;
      ctx.strokeStyle = isBeat ? 'rgba(146, 161, 189, 0.25)' : 'rgba(146, 161, 189, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, PAD_TOP);
      ctx.lineTo(x, h - PAD_BOTTOM);
      ctx.stroke();

      if (isBeat && x - lastLabelX >= 48) {
        ctx.fillStyle = '#7E8EAC';
        ctx.fillText(`${t.toFixed(1)}s`, x + 3, 15);
        lastLabelX = x;
      }
    }

    // 3. Draw workspace-specific tracks & notes
    if (workspace === 'rhythm') {
      const lanes = Math.max(1, currentRhythm.lanes);
      const rowH = plotH / lanes;

      for (let l = 0; l < lanes; l++) {
        const y0 = PAD_TOP + l * rowH;
        ctx.fillStyle = l % 2 === 0 ? 'rgba(255,255,255,0.015)' : 'rgba(0,0,0,0.12)';
        ctx.fillRect(PAD_LEFT, y0, plotW, rowH);

        ctx.strokeStyle = 'rgba(36, 49, 78, 0.7)';
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.lineTo(w, y0);
        ctx.stroke();

        const color = LANE_COLORS[l % LANE_COLORS.length];
        ctx.fillStyle = color;
        ctx.font = 'bold 11px ui-monospace, SFMono-Regular, monospace';
        ctx.fillText(`L${l + 1} ${keyLabel(currentRhythm.keys[l] ?? '')}`, 6, y0 + rowH / 2 + 4);
      }

      // Rhythm Notes
      currentRhythm.notes.forEach((n, idx) => {
        const endT = n.type === 'Hold' ? n.time + n.duration : n.time;
        if (endT < clampedViewStart - 0.1 || n.time > clampedViewStart + visibleSpanSec + 0.1) return;
        const x1 = timeToX(n.time);
        const rawW = n.type === 'Hold' ? timeToX(endT) - x1 : 14;
        const barW = Math.max(14, rawW);
        const yCenter = PAD_TOP + (n.lane + 0.5) * rowH;
        const barH = Math.min(26, Math.max(14, rowH * 0.62));
        const yTop = yCenter - barH / 2;
        const color = LANE_COLORS[n.lane % LANE_COLORS.length];
        const isSel = selectedRhythmIdx === idx;

        ctx.fillStyle = n.type === 'Hold' ? `${color}CC` : color;
        ctx.beginPath();
        ctx.roundRect(x1, yTop, barW, barH, 6);
        ctx.fill();

        if (isSel) {
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }

        // Right resize grip
        ctx.fillStyle = isSel ? '#FFFFFF' : 'rgba(8,11,19,0.55)';
        ctx.fillRect(x1 + barW - 4, yTop + 3, 2.5, barH - 6);
      });
    } else {
      // Karaoke MIDI piano-roll rows
      const { minMidi, maxMidi } = pitchBounds;
      const span = Math.max(8, maxMidi - minMidi);
      const midiToY = (m: number) => PAD_TOP + (1 - Math.max(0, Math.min(1, (m - minMidi) / span))) * plotH;

      for (let m = Math.ceil(minMidi / 2) * 2; m <= maxMidi; m += 2) {
        const y = midiToY(m);
        const isC = m % 12 === 0;
        ctx.strokeStyle = isC ? 'rgba(81, 222, 209, 0.22)' : 'rgba(146, 161, 189, 0.08)';
        ctx.beginPath();
        ctx.moveTo(PAD_LEFT, y);
        ctx.lineTo(w - PAD_RIGHT, y);
        ctx.stroke();

        ctx.fillStyle = isC ? '#51DED1' : '#64748B';
        ctx.font = '10px ui-monospace, SFMono-Regular, monospace';
        ctx.fillText(midiToNoteName(m), 8, y + 3);
      }

      // Detected YIN Pitch guide dots
      if (vocalRadar) {
        ctx.fillStyle = 'rgba(168, 141, 255, 0.42)';
        for (let px = PAD_LEFT; px < w - PAD_RIGHT; px += 4) {
          const t = clampedViewStart + ((px - PAD_LEFT) / plotW) * visibleSpanSec;
          const idx = Math.floor(t / Math.max(0.005, vocalRadar.step));
          const m = vocalRadar.midi[idx] ?? 0;
          if (m >= minMidi && m <= maxMidi) {
            ctx.fillRect(px, midiToY(m) - 1, 2.5, 2.5);
          }
        }
      }

      // Karaoke phrases
      currentKaraoke.notes.forEach((n, idx) => {
        const endT = n.time + n.duration;
        if (endT < clampedViewStart - 0.1 || n.time > clampedViewStart + visibleSpanSec + 0.1) return;
        const x1 = timeToX(n.time);
        const barW = Math.max(18, timeToX(endT) - x1);
        const cy = midiToY(n.midi);
        const barH = 20;
        const yTop = cy - barH / 2;
        const isSel = selectedKaraokeIdx === idx;
        const fill = n.isGolden ? '#FFCD6F' : '#51DED1';

        ctx.fillStyle = isSel ? fill : n.isGolden ? 'rgba(255, 205, 111, 0.72)' : 'rgba(81, 222, 209, 0.68)';
        ctx.beginPath();
        ctx.roundRect(x1, yTop, barW, barH, 8);
        ctx.fill();

        ctx.strokeStyle = isSel ? '#FFFFFF' : fill;
        ctx.lineWidth = isSel ? 2.2 : 1.2;
        ctx.stroke();

        ctx.fillStyle = '#080B13';
        ctx.font = 'bold 11px Inter, system-ui, sans-serif';
        ctx.fillText(n.lyric, x1 + 6, yTop + 14);

        ctx.fillStyle = isSel ? '#FFFFFF' : 'rgba(8,11,19,0.5)';
        ctx.fillRect(x1 + barW - 4, yTop + 4, 2.5, barH - 8);
      });
    }

    // 4. Playhead line
    if (playheadSec >= clampedViewStart && playheadSec <= clampedViewStart + visibleSpanSec) {
      const px = timeToX(playheadSec);
      ctx.strokeStyle = '#FF718B';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }, [
    workspace,
    activeTrack.radar,
    activeTrack.spec.bpm,
    activeTrack.spec.leadIn,
    currentRhythm,
    currentKaraoke,
    selectedRhythmIdx,
    selectedKaraokeIdx,
    clampedViewStart,
    visibleSpanSec,
    snapSubdiv,
    playheadSec,
    pitchBounds,
    vocalRadar,
  ]);

  const clientToCanvas = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, width: 1000, height: 320 };
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    return { x, y, width: canvas.width, height: canvas.height };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y, width, height } = clientToCanvas(e.clientX, e.clientY);
    const plotW = width - PAD_LEFT - PAD_RIGHT;
    const plotH = height - PAD_TOP - PAD_BOTTOM;

    // Click in ruler top bar -> scrub playhead
    if (y < PAD_TOP) {
      const t = clampedViewStart + ((x - PAD_LEFT) / plotW) * visibleSpanSec;
      seekTo(t);
      return;
    }

    if (x < PAD_LEFT || x > width - PAD_RIGHT || y > height - PAD_BOTTOM) return;
    const clickTime = clampedViewStart + ((x - PAD_LEFT) / plotW) * visibleSpanSec;
    const timeToX = (t: number) => PAD_LEFT + ((t - clampedViewStart) / Math.max(0.1, visibleSpanSec)) * plotW;

    e.currentTarget.setPointerCapture(e.pointerId);

    if (workspace === 'rhythm') {
      const lanes = Math.max(1, currentRhythm.lanes);
      const rowH = plotH / lanes;
      const hitIdx = currentRhythm.notes.findIndex((n) => {
        const x1 = timeToX(n.time);
        const endX = n.type === 'Hold' ? Math.max(x1 + 14, timeToX(n.time + n.duration)) : x1 + 14;
        const cy = PAD_TOP + (n.lane + 0.5) * rowH;
        return x >= x1 - 4 && x <= endX + 4 && Math.abs(y - cy) <= Math.max(12, rowH * 0.42);
      });

      if (hitIdx >= 0) {
        const note = currentRhythm.notes[hitIdx];
        const xEnd = note.type === 'Hold' ? Math.max(timeToX(note.time) + 14, timeToX(note.time + note.duration)) : timeToX(note.time) + 14;
        setSelectedRhythmIdx(hitIdx);
        const nearRightEdge = Math.abs(x - xEnd) <= 7;
        dragRef.current = {
          kind: nearRightEdge ? 'rhythm-resize' : 'rhythm-move',
          index: hitIdx,
          startTime: note.time,
          startX: x,
          currentChart: currentRhythm,
        };
      } else {
        const lane = Math.max(0, Math.min(lanes - 1, Math.floor((y - PAD_TOP) / rowH)));
        const res = addRhythmNote(currentRhythm, snapTime(clickTime), lane, 0);
        commitRhythm(res.chart, res.index);
        transportRef.current?.ensureAudioStarted();
        transportRef.current?.triggerHitTick('Tap');
      }
    } else {
      const { minMidi, maxMidi } = pitchBounds;
      const span = Math.max(8, maxMidi - minMidi);
      const midiToY = (m: number) => PAD_TOP + (1 - Math.max(0, Math.min(1, (m - minMidi) / span))) * plotH;
      const yToMidi = (py: number) =>
        Math.round(minMidi + (1 - Math.max(0, Math.min(1, (py - PAD_TOP) / plotH))) * span);

      const hitIdx = currentKaraoke.notes.findIndex((n) => {
        const x1 = timeToX(n.time);
        const x2 = Math.max(x1 + 18, timeToX(n.time + n.duration));
        const cy = midiToY(n.midi);
        return x >= x1 - 4 && x <= x2 + 4 && Math.abs(y - cy) <= 13;
      });

      if (hitIdx >= 0) {
        const note = currentKaraoke.notes[hitIdx];
        const xEnd = Math.max(timeToX(note.time) + 18, timeToX(note.time + note.duration));
        setSelectedKaraokeIdx(hitIdx);
        transportRef.current?.ensureAudioStarted();
        transportRef.current?.triggerGuideMidi(note.midi, 0.2, 0.35);
        dragRef.current = {
          kind: Math.abs(x - xEnd) <= 7 ? 'karaoke-resize' : 'karaoke-move',
          index: hitIdx,
          startTime: note.time,
          startMidi: note.midi,
          startX: x,
          startY: y,
          lastPreviewMidi: note.midi,
          currentChart: currentKaraoke,
        };
      } else {
        const midi = yToMidi(y);
        const res = addKaraokeNote(currentKaraoke, snapTime(clickTime), midi, 0.45, 'Ла', false);
        commitKaraoke(res.chart, res.index);
        transportRef.current?.ensureAudioStarted();
        transportRef.current?.triggerGuideMidi(midi, 0.22, 0.4);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const { x, y, width, height } = clientToCanvas(e.clientX, e.clientY);
    const plotW = width - PAD_LEFT - PAD_RIGHT;
    const plotH = height - PAD_TOP - PAD_BOTTOM;
    const secPerPx = visibleSpanSec / Math.max(1, plotW);

    if (drag.kind === 'rhythm-move') {
      const lanes = Math.max(1, currentRhythm.lanes);
      const rowH = plotH / lanes;
      const deltaSec = (x - drag.startX) * secPerPx;
      const nextTime = snapTime(drag.startTime + deltaSec);
      const nextLane = Math.max(0, Math.min(lanes - 1, Math.floor((y - PAD_TOP) / rowH)));
      const res = updateRhythmNote(rhythmHistory.present, drag.index, {
        time: nextTime,
        lane: nextLane,
      });
      drag.index = res.index;
      drag.currentChart = res.chart;
      setRhythmHistory((h) => ({ ...h, present: res.chart }));
      setSelectedRhythmIdx(res.index);
    } else if (drag.kind === 'rhythm-resize') {
      const note = rhythmHistory.present.notes[drag.index];
      if (!note) return;
      const pointerT = clampedViewStart + ((x - PAD_LEFT) / plotW) * visibleSpanSec;
      const dur = Math.max(0, pointerT - note.time);
      const isHold = dur >= 0.14;
      const res = updateRhythmNote(rhythmHistory.present, drag.index, {
        type: isHold ? 'Hold' : 'Tap',
        duration: isHold ? Math.round(dur * 1000) / 1000 : 0,
      });
      drag.index = res.index;
      drag.currentChart = res.chart;
      setRhythmHistory((h) => ({ ...h, present: res.chart }));
      setSelectedRhythmIdx(res.index);
    } else if (drag.kind === 'karaoke-move') {
      const { minMidi, maxMidi } = pitchBounds;
      const span = Math.max(8, maxMidi - minMidi);
      const deltaSec = (x - drag.startX) * secPerPx;
      const deltaMidi = -Math.round(((y - drag.startY) / Math.max(1, plotH)) * span);
      const nextMidi = Math.max(36, Math.min(84, drag.startMidi + deltaMidi));
      if (nextMidi !== drag.lastPreviewMidi) {
        drag.lastPreviewMidi = nextMidi;
        transportRef.current?.ensureAudioStarted();
        transportRef.current?.triggerGuideMidi(nextMidi, 0.15, 0.35);
      }
      const res = updateKaraokeNote(karaokeHistory.present, drag.index, {
        time: snapTime(drag.startTime + deltaSec),
        midi: nextMidi,
      });
      drag.index = res.index;
      drag.currentChart = res.chart;
      setKaraokeHistory((h) => ({ ...h, present: res.chart }));
      setSelectedKaraokeIdx(res.index);
    } else if (drag.kind === 'karaoke-resize') {
      const note = karaokeHistory.present.notes[drag.index];
      if (!note) return;
      const pointerT = clampedViewStart + ((x - PAD_LEFT) / plotW) * visibleSpanSec;
      const dur = Math.max(0.1, pointerT - note.time);
      const res = updateKaraokeNote(karaokeHistory.present, drag.index, {
        duration: Math.round(dur * 1000) / 1000,
      });
      drag.index = res.index;
      drag.currentChart = res.chart;
      setKaraokeHistory((h) => ({ ...h, present: res.chart }));
      setSelectedKaraokeIdx(res.index);
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (drag.kind === 'rhythm-move' || drag.kind === 'rhythm-resize') {
      // Snapshot clean undo entry
      setRhythmHistory((h) => pushEditorHistory(h, drag.currentChart));
    } else {
      setKaraokeHistory((h) => pushEditorHistory(h, drag.currentChart));
    }
  };

  const rhythmDiff = useMemo(() => computeChartDifficulty(currentRhythm), [currentRhythm]);
  const karaokeDiff = useMemo(() => computeKaraokeDifficulty(currentKaraoke), [currentKaraoke]);

  const selRhythmNote =
    selectedRhythmIdx !== null ? currentRhythm.notes[selectedRhythmIdx] ?? null : null;
  const selKaraokeNote =
    selectedKaraokeIdx !== null ? currentKaraoke.notes[selectedKaraokeIdx] ?? null : null;

  const canUndo =
    workspace === 'rhythm' ? rhythmHistory.past.length > 0 : karaokeHistory.past.length > 0;
  const canRedo =
    workspace === 'rhythm' ? rhythmHistory.future.length > 0 : karaokeHistory.future.length > 0;

  return (
    <div className="space-y-5" data-testid="timeline-editor">
      {/* Editor Header Toolbar */}
      <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-[#51DED1]/20 px-2 py-0.5 font-mono-tabular text-[11px] font-bold text-[#51DED1] uppercase">
                {workspace === 'rhythm' ? `Редактор ритма · ${currentRhythm.lanes}K` : 'Piano-Roll · Караоке'}
              </span>
              {workspace === 'rhythm' ? (
                <span className="font-mono-tabular text-xs font-bold text-[#FFCD6F]">
                  {currentRhythm.notes.length} нот · ★ {rhythmDiff.stars.toFixed(2)}
                </span>
              ) : (
                <span className="font-mono-tabular text-xs font-bold text-[#FFCD6F]">
                  {currentKaraoke.notes.length} фраз · ★ {karaokeDiff.stars.toFixed(2)}
                </span>
              )}
            </div>
            <input
              type="text"
              value={workspace === 'rhythm' ? rhythmName : karaokeName}
              onChange={(e) =>
                workspace === 'rhythm' ? setRhythmName(e.target.value) : setKaraokeName(e.target.value)
              }
              aria-label="Название редактируемой карты"
              className="w-full max-w-lg rounded-lg border border-[#2B3B5C] bg-[#0B101E] px-3 py-1.5 font-display text-sm font-bold text-[#EBF1FD] focus:border-[#51DED1] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#51DED1] px-3.5 text-xs font-bold text-[#080B13]"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              {isPlaying ? 'Пауза' : 'Предпрослушка'}
            </button>
            <button
              type="button"
              onClick={() => seekTo(0)}
              aria-label="В начало трека"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#161F36] text-[#CBD5E1]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!canUndo}
              onClick={handleUndo}
              title="Отменить (Ctrl+Z)"
              aria-label="Отменить действие"
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-2.5 text-xs font-semibold text-[#CBD5E1] disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={handleRedo}
              title="Повторить (Ctrl+Shift+Z)"
              aria-label="Повторить действие"
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-2.5 text-xs font-semibold text-[#CBD5E1] disabled:opacity-40"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Grid Snap, Zoom & Save Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1E2A45] pt-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1 rounded-lg bg-[#0B101E] p-1">
              <span className="px-2 text-[11px] text-[#7E8EAC]">Сетка:</span>
              {([0, 2, 4, 8] as const).map((sub) => (
                <button
                  key={sub}
                  type="button"
                  onClick={() => setSnapSubdiv(sub)}
                  className={`rounded-md px-2 py-1 font-mono-tabular text-[11px] font-semibold ${
                    snapSubdiv === sub ? 'bg-[#FFCD6F] text-[#080B13]' : 'text-[#92A1BD]'
                  }`}
                >
                  {sub === 0 ? 'Выкл' : `1/${sub * 2}`}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-[#0B101E] p-1">
              <button
                type="button"
                aria-label="Отдалить таймлайн"
                onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.5) * 10) / 10))}
                className="rounded px-1.5 py-1 text-[#CBD5E1] hover:text-[#51DED1]"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono-tabular text-[11px] text-[#EBF1FD]">
                {zoom.toFixed(1)}x
              </span>
              <button
                type="button"
                aria-label="Приблизить таймлайн"
                onClick={() => setZoom((z) => Math.min(5, Math.round((z + 0.5) * 10) / 10))}
                className="rounded px-1.5 py-1 text-[#CBD5E1] hover:text-[#51DED1]"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                if (workspace === 'rhythm') {
                  const res = addRhythmNote(currentRhythm, snapTime(playheadSec), 0, 0);
                  commitRhythm(res.chart, res.index);
                } else {
                  const res = addKaraokeNote(currentKaraoke, snapTime(playheadSec), 60, 0.45, 'Ла', false);
                  commitKaraoke(res.chart, res.index);
                }
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-2.5 text-xs font-semibold text-[#51DED1]"
            >
              <Plus className="h-3.5 w-3.5" />
              {workspace === 'rhythm' ? 'Нота в курсор' : 'Фраза в курсор'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {((workspace === 'rhythm' && rhythmSavedId) ||
              (workspace === 'karaoke' && karaokeSavedId)) && (
              <button
                type="button"
                onClick={() => {
                  if (workspace === 'rhythm') {
                    onSaveRhythm(currentRhythm, rhythmName, rhythmSavedId);
                  } else {
                    onSaveKaraoke(currentKaraoke, karaokeName, karaokeSavedId);
                  }
                  setSaveBanner('Изменения сохранены!');
                  window.setTimeout(() => setSaveBanner(''), 2500);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#A88DFF] px-3.5 text-xs font-bold text-[#080B13]"
              >
                <Save className="h-3.5 w-3.5" />
                Обновить карту
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (workspace === 'rhythm') {
                  onSaveRhythm(currentRhythm, `${rhythmName} (Ред.)`);
                } else {
                  onSaveKaraoke(currentKaraoke, `${karaokeName} (Ред.)`);
                }
                setSaveBanner('Сохранено как новая карта!');
                window.setTimeout(() => setSaveBanner(''), 2500);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-3.5 text-xs font-semibold text-[#EBF1FD]"
            >
              <Save className="h-3.5 w-3.5 text-[#51DED1]" />
              Сохранить копию
            </button>

            <button
              type="button"
              onClick={() => {
                if (workspace === 'rhythm') {
                  onPlayRhythm(currentRhythm, rhythmName);
                } else {
                  onPlayKaraoke(currentKaraoke, karaokeName);
                }
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#FFCD6F] px-3.5 text-xs font-bold text-[#080B13]"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Играть
            </button>
          </div>
        </div>

        {saveBanner && (
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#51DED1]">
            <Check className="h-3.5 w-3.5" />
            {saveBanner}
          </div>
        )}
      </section>

      {/* Interactive Canvas */}
      <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#92A1BD]">
          <span>
            Клик по пустой клетке — добавить · Перетаскивание центра — сместить время/линию · Тяните за правый край — изменить длину
          </span>
          <span className="font-mono-tabular text-[#EBF1FD]">
            {playheadSec.toFixed(2)}s / {duration.toFixed(1)}s
          </span>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#23304C]">
          <canvas
            ref={canvasRef}
            data-testid="timeline-editor-canvas"
            width={1180}
            height={workspace === 'rhythm' ? 280 : 340}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="block w-full cursor-crosshair touch-none"
            style={{ height: workspace === 'rhythm' ? '280px' : '340px' }}
          />
        </div>

        {/* Scroll window slider when zoomed */}
        {maxViewStart > 0.05 && (
          <div className="flex items-center gap-3 text-xs text-[#92A1BD]">
            <span className="font-mono-tabular shrink-0">Окно: {clampedViewStart.toFixed(1)}s</span>
            <input
              type="range"
              min={0}
              max={maxViewStart}
              step={0.1}
              value={clampedViewStart}
              onChange={(e) => setViewStartSec(Number(e.target.value))}
              aria-label="Прокрутка таймлайна"
              className="w-full accent-[#51DED1]"
            />
            <span className="font-mono-tabular shrink-0">
              {(clampedViewStart + visibleSpanSec).toFixed(1)}s
            </span>
          </div>
        )}
      </section>

      {/* Selected Item Inspector */}
      <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
        {workspace === 'rhythm' ? (
          selRhythmNote && selectedRhythmIdx !== null ? (
            <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-mono-tabular font-bold text-[#51DED1]">
                  Нота #{selectedRhythmIdx + 1}
                </span>
                <div className="flex items-center gap-1 rounded-lg bg-[#0B101E] px-2 py-1 font-mono-tabular">
                  <button
                    type="button"
                    onClick={() => {
                      const res = updateRhythmNote(currentRhythm, selectedRhythmIdx, {
                        time: Math.max(0, selRhythmNote.time - 0.01),
                      });
                      commitRhythm(res.chart, res.index);
                    }}
                    className="px-1.5 text-[#CBD5E1] hover:text-[#51DED1]"
                  >
                    −10ms
                  </button>
                  <span className="text-[#EBF1FD]">{selRhythmNote.time.toFixed(3)}s</span>
                  <button
                    type="button"
                    onClick={() => {
                      const res = updateRhythmNote(currentRhythm, selectedRhythmIdx, {
                        time: selRhythmNote.time + 0.01,
                      });
                      commitRhythm(res.chart, res.index);
                    }}
                    className="px-1.5 text-[#CBD5E1] hover:text-[#51DED1]"
                  >
                    +10ms
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  {Array.from({ length: currentRhythm.lanes }).map((_, l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => {
                        const res = updateRhythmNote(currentRhythm, selectedRhythmIdx, { lane: l });
                        commitRhythm(res.chart, res.index);
                      }}
                      className={`rounded-md px-2 py-1 font-mono-tabular font-bold ${
                        selRhythmNote.lane === l
                          ? 'bg-[#51DED1] text-[#080B13]'
                          : 'bg-[#0B101E] text-[#92A1BD]'
                      }`}
                    >
                      L{l + 1}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const nextType = selRhythmNote.type === 'Hold' ? 'Tap' : 'Hold';
                    const res = updateRhythmNote(currentRhythm, selectedRhythmIdx, {
                      type: nextType,
                      duration: nextType === 'Hold' ? Math.max(0.35, selRhythmNote.duration) : 0,
                    });
                    commitRhythm(res.chart, res.index);
                  }}
                  className={`rounded-lg px-2.5 py-1 font-semibold ${
                    selRhythmNote.type === 'Hold'
                      ? 'bg-[#A88DFF] text-[#080B13]'
                      : 'border border-[#2B3B5C] bg-[#0B101E] text-[#EBF1FD]'
                  }`}
                >
                  {selRhythmNote.type === 'Hold'
                    ? `Hold (${selRhythmNote.duration.toFixed(2)}s)`
                    : 'Tap (сделать Hold)'}
                </button>
              </div>

              <button
                type="button"
                onClick={handleDeleteSelected}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF718B]/50 bg-[#26121C] px-3 py-1.5 font-semibold text-[#FF718B]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Удалить (Del)
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#92A1BD]">
              <Music2 className="h-4 w-4 text-[#51DED1]" />
              Нажмите на ноту выше для настройки времени, дорожки или длительности Hold.
            </div>
          )
        ) : selKaraokeNote && selectedKaraokeIdx !== null ? (
          <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono-tabular font-bold text-[#51DED1]">
                Фраза #{selectedKaraokeIdx + 1}
              </span>
              <input
                type="text"
                value={selKaraokeNote.lyric}
                onChange={(e) => {
                  const res = updateKaraokeNote(currentKaraoke, selectedKaraokeIdx, {
                    lyric: e.target.value,
                  });
                  setKaraokeHistory((h) => ({ ...h, present: res.chart }));
                }}
                onBlur={() => setKaraokeHistory((h) => pushEditorHistory(h, h.present))}
                aria-label="Слог или текст фразы"
                className="w-28 rounded-lg border border-[#2B3B5C] bg-[#0B101E] px-2.5 py-1 text-xs font-bold text-[#EBF1FD] focus:border-[#51DED1] focus:outline-none"
              />

              <div className="flex items-center gap-1 rounded-lg bg-[#0B101E] px-2 py-1 font-mono-tabular">
                <button
                  type="button"
                  onClick={() => {
                    const nextMidi = Math.max(36, selKaraokeNote.midi - 1);
                    const res = updateKaraokeNote(currentKaraoke, selectedKaraokeIdx, { midi: nextMidi });
                    commitKaraoke(res.chart, res.index);
                    transportRef.current?.ensureAudioStarted();
                    transportRef.current?.triggerGuideMidi(nextMidi, 0.2, 0.35);
                  }}
                  className="px-1.5 text-[#CBD5E1] hover:text-[#51DED1]"
                >
                  −1 st
                </button>
                <span className="min-w-[2.4rem] text-center font-bold text-[#FFCD6F]">
                  {midiToNoteName(selKaraokeNote.midi)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const nextMidi = Math.min(84, selKaraokeNote.midi + 1);
                    const res = updateKaraokeNote(currentKaraoke, selectedKaraokeIdx, { midi: nextMidi });
                    commitKaraoke(res.chart, res.index);
                    transportRef.current?.ensureAudioStarted();
                    transportRef.current?.triggerGuideMidi(nextMidi, 0.2, 0.35);
                  }}
                  className="px-1.5 text-[#CBD5E1] hover:text-[#51DED1]"
                >
                  +1 st
                </button>
              </div>

              <div className="flex items-center gap-1 rounded-lg bg-[#0B101E] px-2 py-1 font-mono-tabular">
                <span className="text-[#7E8EAC]">Длит.:</span>
                <button
                  type="button"
                  onClick={() => {
                    const res = updateKaraokeNote(currentKaraoke, selectedKaraokeIdx, {
                      duration: Math.max(0.1, selKaraokeNote.duration - 0.08),
                    });
                    commitKaraoke(res.chart, res.index);
                  }}
                  className="px-1 text-[#CBD5E1]"
                >
                  −
                </button>
                <span className="text-[#EBF1FD]">{selKaraokeNote.duration.toFixed(2)}s</span>
                <button
                  type="button"
                  onClick={() => {
                    const res = updateKaraokeNote(currentKaraoke, selectedKaraokeIdx, {
                      duration: selKaraokeNote.duration + 0.08,
                    });
                    commitKaraoke(res.chart, res.index);
                  }}
                  className="px-1 text-[#CBD5E1]"
                >
                  +
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const res = updateKaraokeNote(currentKaraoke, selectedKaraokeIdx, {
                    isGolden: !selKaraokeNote.isGolden,
                  });
                  commitKaraoke(res.chart, res.index);
                }}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold ${
                  selKaraokeNote.isGolden
                    ? 'bg-[#FFCD6F] text-[#080B13]'
                    : 'border border-[#2B3B5C] bg-[#0B101E] text-[#CBD5E1]'
                }`}
              >
                <Star className="h-3.5 w-3.5" />
                Golden 2x
              </button>
            </div>

            <button
              type="button"
              onClick={handleDeleteSelected}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF718B]/50 bg-[#26121C] px-3 py-1.5 font-semibold text-[#FF718B]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Удалить (Del)
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[#92A1BD]">
            <Sparkles className="h-4 w-4 text-[#FFCD6F]" />
            Нажмите на вокальную фразу в Piano-Roll для редактирования слога, высоты (MIDI), длительности или статуса Golden.
          </div>
        )}
      </section>
    </div>
  );
}
