"use client";
/**
 * HARDWARE — UHAC-24 DIY audio interface build guide.
 * Research notes, the 8-sheet schematic package (zoom + pan viewer on a
 * light "engineering paper" card), the sourced BOM and the power-on build
 * plan. All content comes from src/lib/hardwareGuide.ts — no invented data.
 */
import { useState } from "react";
import {
  BookOpen,
  Check,
  CircuitBoard,
  ClipboardList,
  Cpu,
  Download,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  ListChecks,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import { HARDWARE_GUIDE, type GuideSection, type SchematicSheet } from "@/lib/hardwareGuide";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LED } from "@/components/console/controls";

const GUIDE = HARDWARE_GUIDE;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.25;

/* ---------------------------------------------------------------- helpers */

/** Console-styled data table (shadcn Table on the console palette). */
function GuideTable({
  headers,
  rows,
  lastColRight = false,
}: {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  lastColRight?: boolean;
}) {
  const last = headers.length - 1;
  return (
    <div className="rounded-sm border border-[var(--console-border)]">
      <Table className="text-[10px]">
        <TableHeader>
          <TableRow className="hover:bg-transparent border-[var(--console-border)] bg-[var(--console-panel-3)]/40">
            {headers.map((h, i) => (
              <TableHead
                key={h + i}
                className={`h-8 px-2.5 text-[8.5px] font-bold tracking-[0.1em] uppercase text-[var(--console-text-faint)] ${
                  lastColRight && i === last ? "text-right" : ""
                }`}
              >
                {h}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, r) => (
            <TableRow
              key={row.join("|") + r}
              className="border-[var(--console-border)]/70 hover:bg-[var(--console-panel-3)]/40"
            >
              {row.map((cell, c) => (
                <TableCell
                  key={c}
                  className={`px-2.5 py-2 align-top text-[var(--console-text-dim)] ${
                    lastColRight && c === last ? "text-right console-num text-[var(--console-text)]" : ""
                  }`}
                >
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** One research section from the guide (paragraphs / bullets / table). */
function ResearchSection({ section }: { section: GuideSection }) {
  return (
    <Card className="console-panel gap-0 rounded-lg py-0 text-[var(--console-text)]">
      <CardHeader className="px-3 py-2.5">
        <CardTitle className="text-[11px] font-bold leading-snug tracking-[0.06em] text-[var(--console-text)]">
          {section.title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 border-t border-[var(--console-border)] px-3 py-3">
        {section.paragraphs?.map((p, i) => (
          <p key={i} className="text-[10.5px] leading-relaxed text-[var(--console-text-dim)]">
            {p}
          </p>
        ))}
        {section.bullets && section.bullets.length > 0 && (
          <ul className="space-y-1.5">
            {section.bullets.map((b, i) => (
              <li key={i} className="flex gap-2 text-[10px] leading-relaxed text-[var(--console-text-dim)]">
                <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-[1px] bg-[var(--sig-cyan)]" />
                <span className="min-w-0">{b}</span>
              </li>
            ))}
          </ul>
        )}
        {section.table && (
          <GuideTable headers={section.table.headers} rows={section.table.rows} />
        )}
      </CardContent>
    </Card>
  );
}

/* ----------------------------------------------------- schematic viewer */

function SchematicViewer({
  sheet,
  zoom,
  onZoom,
}: {
  sheet: SchematicSheet;
  zoom: number;
  onZoom: (next: number) => void;
}) {
  const zoomBtn =
    "flex h-11 w-11 items-center justify-center rounded-sm border transition-colors disabled:cursor-not-allowed disabled:opacity-30";
  return (
    <div className="console-panel min-w-0 space-y-3 p-3">
      {/* sheet header + zoom controls */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--console-border)] pb-2.5">
        <FileSpreadsheet size={13} className="shrink-0 text-[var(--sig-cyan)]" />
        <span className="text-[11px] font-bold tracking-[0.12em] text-[var(--console-text)]">
          SHEET {sheet.no}/8&nbsp;·&nbsp;
          <span className="text-[var(--sig-cyan)]">{sheet.title.toUpperCase()}</span>
        </span>
        <span className="console-label hidden min-w-0 truncate md:inline">{sheet.file}</span>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Zoom schematic out"
            title="Zoom out"
            disabled={zoom <= ZOOM_MIN + 0.001}
            onClick={() => onZoom(Math.max(ZOOM_MIN, zoom - ZOOM_STEP))}
            className={`${zoomBtn} border-[var(--console-border)] text-[var(--console-text-dim)] hover:border-[var(--sig-cyan-dim)] hover:text-[var(--sig-cyan)]`}
          >
            <Minus size={14} />
          </button>
          <span
            aria-live="polite"
            className="console-num w-12 text-center text-[10px] font-semibold text-[var(--console-text)]"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom schematic in"
            title="Zoom in"
            disabled={zoom >= ZOOM_MAX - 0.001}
            onClick={() => onZoom(Math.min(ZOOM_MAX, zoom + ZOOM_STEP))}
            className={`${zoomBtn} border-[var(--console-border)] text-[var(--console-text-dim)] hover:border-[var(--sig-cyan-dim)] hover:text-[var(--sig-cyan)]`}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            aria-label="Reset schematic zoom"
            title="Reset zoom (100%)"
            onClick={() => onZoom(1)}
            className={`${zoomBtn} border-[var(--console-border)] text-[var(--console-text-dim)] hover:border-[var(--sig-cyan-dim)] hover:text-[var(--sig-cyan)]`}
          >
            <RotateCcw size={13} />
          </button>
        </div>
      </div>

      {/* the sheet itself — always on light engineering paper, whatever the
          console theme. Pan by dragging (touch or scroll wheel); the scaled
          vector sheet scrolls inside this well. */}
      <div className="console-scroll h-[38vh] min-h-[260px] overflow-auto rounded-md border border-[var(--console-border)] bg-white p-3 dark:bg-neutral-100 lg:h-[52vh]">
        <img
          src={sheet.file}
          alt={`Schematic sheet ${sheet.no} — ${sheet.title}`}
          draggable={false}
          style={{ width: `${zoom * 100}%` }}
          className="block h-auto max-w-none select-none"
        />
      </div>

      {/* summary + notes + file links */}
      <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0 space-y-2">
          <p className="text-[10px] leading-relaxed text-[var(--console-text-dim)]">
            {sheet.summary}
          </p>
          <ul className="space-y-1">
            {sheet.notes.map((n, i) => (
              <li
                key={i}
                className="flex gap-2 text-[9.5px] leading-relaxed text-[var(--console-text-faint)]"
              >
                <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-[var(--sig-warn)]" />
                <span className="min-w-0">{n}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap gap-1.5 md:flex-col md:items-end">
          <a
            href={sheet.file}
            target="_blank"
            rel="noreferrer"
            title={`Open sheet ${sheet.no} as SVG in a new tab`}
            className="flex h-11 items-center gap-1.5 rounded-sm border border-[var(--console-border)] px-3 text-[9px] font-bold tracking-[0.12em] text-[var(--console-text-dim)] transition-colors hover:border-[var(--sig-cyan-dim)] hover:text-[var(--sig-cyan)]"
          >
            <ExternalLink size={11} /> OPEN SVG
          </a>
          <a
            href={sheet.png}
            download
            title={`Download sheet ${sheet.no} as PNG`}
            className="flex h-11 items-center gap-1.5 rounded-sm border border-[var(--console-border)] px-3 text-[9px] font-bold tracking-[0.12em] text-[var(--console-text-dim)] transition-colors hover:border-[var(--sig-cyan-dim)] hover:text-[var(--sig-cyan)]"
          >
            <FileDown size={11} /> PNG
          </a>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- workspace */

export default function HardwareWorkspace() {
  // viewer state lives here (not inside the tab) so the selected sheet and
  // zoom survive switching tabs — Radix unmounts inactive tab content.
  const [sheetId, setSheetId] = useState<string>(GUIDE.sheets[0].id);
  const [zoom, setZoom] = useState(1);
  const [checked, setChecked] = useState<boolean[]>(() => GUIDE.acceptance.map(() => false));

  const sheet = GUIDE.sheets.find((s) => s.id === sheetId) ?? GUIDE.sheets[0];
  const doneCount = checked.filter(Boolean).length;
  const total = GUIDE.acceptance.length;

  const toggleAcceptance = (i: number) =>
    setChecked((prev) => prev.map((v, idx) => (idx === i ? !v : v)));

  const tabTriggerClass =
    "h-11 flex-none gap-2 rounded-md border-transparent px-4 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--console-text-dim)] transition-colors hover:text-[var(--console-text)] data-[state=active]:bg-[var(--console-panel-3)] data-[state=active]:text-[var(--sig-green)] data-[state=active]:shadow-[inset_0_0_10px_var(--sig-green-glow)]";

  return (
    <div className="flex h-full flex-col space-y-3 p-3">
      {/* workspace header — title, revision, PDF download */}
      <div className="console-panel flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-1.5">
        <CircuitBoard size={13} className="shrink-0 text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">
          HARDWARE · BUILD GUIDE
        </span>
        <span className="console-label hidden truncate lg:inline">DIY 24-IN / 8-OUT USB AUDIO INTERFACE</span>
        <div className="flex-1" />
        <Badge
          variant="outline"
          title={GUIDE.meta.revision}
          className="h-6 max-w-[150px] shrink-0 truncate rounded-sm border-[var(--sig-warn-dim)] bg-[var(--sig-warn)]/10 text-[8px] font-bold tracking-wider text-[var(--sig-warn)] sm:max-w-[300px]"
        >
          {GUIDE.meta.revision}
        </Badge>
        <a
          href="/hardware/UHAC-24-Build-Guide.pdf"
          download
          title="Download the full UHAC-24 build guide (PDF)"
          className="flex h-11 shrink-0 items-center gap-2 rounded-sm border border-[var(--sig-warn-dim)] px-3.5 text-[9px] font-bold tracking-[0.14em] text-[var(--sig-warn)] transition-colors hover:border-[var(--sig-warn)] hover:bg-[var(--sig-warn)]/10"
        >
          <Download size={12} />
          <span className="hidden sm:inline">DOWNLOAD PDF BUILD GUIDE</span>
          <span className="sm:hidden">PDF GUIDE</span>
        </a>
      </div>

      {/* title + key specifications strip */}
      <div className="console-panel shrink-0 space-y-3 p-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-[13px] font-bold tracking-wide text-[var(--console-text)]">
            {GUIDE.meta.title}
          </span>
          <span className="text-[9.5px] leading-snug text-[var(--console-text-faint)]">
            {GUIDE.meta.subtitle}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-[var(--console-border)] pt-2.5 md:grid-cols-3 xl:grid-cols-5">
          {GUIDE.specs.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <div className="console-label mb-1 flex items-center gap-1.5">
                <Cpu size={9} className="shrink-0 text-[var(--console-text-faint)]" />
                <span className="truncate">{k.toUpperCase()}</span>
              </div>
              <div className="console-num text-[9px] leading-snug text-[var(--console-text-dim)]">{v}</div>
            </div>
          ))}
        </div>
      </div>

      {/* section navigation */}
      <Tabs defaultValue="overview" className="flex min-h-0 flex-1 flex-col gap-3">
        <TabsList className="console-scroll h-auto w-full shrink-0 justify-start gap-1 overflow-x-auto rounded-md border border-[var(--console-border)] bg-[var(--console-inset)] p-1 sm:w-fit">
          <TabsTrigger value="overview" className={tabTriggerClass}>
            <BookOpen size={12} /> Overview
          </TabsTrigger>
          <TabsTrigger value="schematics" className={tabTriggerClass}>
            <FileSpreadsheet size={12} /> Schematics
          </TabsTrigger>
          <TabsTrigger value="bom" className={tabTriggerClass}>
            <ClipboardList size={12} /> BOM &amp; Sourcing
          </TabsTrigger>
          <TabsTrigger value="build" className={tabTriggerClass}>
            <ListChecks size={12} /> Build Plan
          </TabsTrigger>
        </TabsList>

        {/* OVERVIEW — research sections */}
        <TabsContent value="overview" className="console-scroll min-h-0 flex-1 overflow-y-auto pr-0.5 outline-none">
          <div className="max-w-5xl space-y-3">
            {GUIDE.research.map((section) => (
              <ResearchSection key={section.id} section={section} />
            ))}
          </div>
        </TabsContent>

        {/* SCHEMATICS — sheet selector + zoomable viewer */}
        <TabsContent value="schematics" className="console-scroll min-h-0 flex-1 overflow-y-auto pr-0.5 outline-none">
          <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[228px_minmax(0,1fr)]">
            <div className="console-panel min-w-0 p-2">
              <div className="console-label border-b border-[var(--console-border)] px-1 pb-2">
                SCHEMATIC SHEETS 1–8
              </div>
              <div className="console-scroll mt-2 flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:overflow-x-visible lg:pb-0">
                {GUIDE.sheets.map((s) => {
                  const active = s.id === sheet.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSheetId(s.id)}
                      aria-current={active ? "true" : undefined}
                      title={s.title}
                      className={`flex h-11 shrink-0 items-center gap-2 rounded-sm border px-2.5 text-left transition-colors lg:w-full lg:shrink ${
                        active
                          ? "border-[var(--sig-cyan-dim)] bg-[var(--sig-cyan)]/10 text-[var(--sig-cyan)]"
                          : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:border-[var(--console-border-hi)] hover:text-[var(--console-text)]"
                      }`}
                    >
                      <span
                        className={`console-num flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[10px] font-bold ${
                          active
                            ? "bg-[var(--sig-cyan)]/20 text-[var(--sig-cyan)]"
                            : "bg-[var(--console-inset)] text-[var(--console-text-faint)]"
                        }`}
                      >
                        {s.no}
                      </span>
                      <span className="truncate whitespace-nowrap text-[9.5px] font-semibold tracking-wide">
                        {s.title}
                      </span>
                      <LED on={active} color="cyan" size={4} />
                    </button>
                  );
                })}
              </div>
            </div>
            <SchematicViewer sheet={sheet} zoom={zoom} onZoom={setZoom} />
          </div>
        </TabsContent>

        {/* BOM & SOURCING */}
        <TabsContent value="bom" className="console-scroll min-h-0 flex-1 overflow-y-auto pr-0.5 outline-none">
          <div className="space-y-3">
            {GUIDE.bom.map((g) => (
              <Card key={g.group} className="console-panel gap-0 rounded-lg py-0 text-[var(--console-text)]">
                <CardHeader className="px-3 py-2.5">
                  <CardTitle className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[var(--console-text)]">
                    {g.group}
                  </CardTitle>
                  <CardAction className="pr-3">
                    <span className="console-num text-[8px] tracking-wider text-[var(--console-text-faint)]">
                      {g.items.length} LINE ITEMS
                    </span>
                  </CardAction>
                </CardHeader>
                <CardContent className="border-t border-[var(--console-border)] px-0 py-0">
                  <Table className="text-[10px]">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent border-[var(--console-border)] bg-[var(--console-panel-3)]/40">
                        <TableHead className="h-8 px-2.5 text-[8.5px] font-bold uppercase tracking-[0.1em] text-[var(--console-text-faint)]">
                          REF
                        </TableHead>
                        <TableHead className="h-8 px-2.5 text-[8.5px] font-bold uppercase tracking-[0.1em] text-[var(--console-text-faint)]">
                          PART
                        </TableHead>
                        <TableHead className="h-8 px-2.5 text-[8.5px] font-bold uppercase tracking-[0.1em] text-[var(--console-text-faint)]">
                          QTY
                        </TableHead>
                        <TableHead className="h-8 px-2.5 text-[8.5px] font-bold uppercase tracking-[0.1em] text-[var(--console-text-faint)]">
                          PURPOSE
                        </TableHead>
                        <TableHead className="h-8 px-2.5 text-[8.5px] font-bold uppercase tracking-[0.1em] text-[var(--console-text-faint)]">
                          SOURCE
                        </TableHead>
                        <TableHead className="h-8 px-2.5 text-right text-[8.5px] font-bold uppercase tracking-[0.1em] text-[var(--console-text-faint)]">
                          EST USD
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {g.items.map((it) => (
                        <TableRow
                          key={it.ref + it.part}
                          className="border-[var(--console-border)]/70 hover:bg-[var(--console-panel-3)]/40"
                        >
                          <TableCell className="console-num px-2.5 py-2 align-top text-[var(--console-text-faint)]">
                            {it.ref}
                          </TableCell>
                          <TableCell className="px-2.5 py-2 align-top font-semibold text-[var(--console-text)]">
                            {it.part}
                          </TableCell>
                          <TableCell className="console-num px-2.5 py-2 align-top text-[var(--console-text-dim)]">
                            {it.qty}
                          </TableCell>
                          <TableCell className="px-2.5 py-2 align-top text-[var(--console-text-dim)]">
                            {it.purpose}
                          </TableCell>
                          <TableCell className="px-2.5 py-2 align-top text-[var(--console-text-dim)]">
                            {it.source}
                          </TableCell>
                          <TableCell className="console-num px-2.5 py-2 text-right align-top font-semibold text-[var(--console-text)]">
                            {it.est}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        {/* BUILD PLAN — stages + acceptance checklist */}
        <TabsContent value="build" className="console-scroll min-h-0 flex-1 overflow-y-auto pr-0.5 outline-none">
          <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
            <Card className="console-panel gap-0 rounded-lg py-0 text-[var(--console-text)]">
              <CardHeader className="px-3 py-2.5">
                <CardTitle className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[var(--console-text)]">
                  Build plan · power-on sequence
                </CardTitle>
                <CardAction className="pr-3">
                  <span className="console-num text-[8px] tracking-wider text-[var(--console-text-faint)]">
                    {GUIDE.buildStages.length} STAGES
                  </span>
                </CardAction>
              </CardHeader>
              <CardContent className="border-t border-[var(--console-border)] px-3 py-1">
                <ol className="divide-y divide-[var(--console-border)]/60">
                  {GUIDE.buildStages.map((st) => (
                    <li key={st.stage} className="flex gap-3 py-3">
                      <span className="console-num mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] bg-[var(--sig-green)]/15 text-[10px] font-bold text-[var(--sig-green)]">
                        {st.stage}
                      </span>
                      <div className="min-w-0 space-y-1">
                        <div className="text-[10.5px] font-bold tracking-[0.06em] text-[var(--console-text)]">
                          {st.title}
                        </div>
                        <p className="text-[9.5px] leading-relaxed text-[var(--console-text-faint)]">
                          {st.detail}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>

            <Card className="console-panel gap-0 rounded-lg py-0 text-[var(--console-text)]">
              <CardHeader className="px-3 py-2.5">
                <CardTitle className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[var(--console-text)]">
                  Acceptance checklist
                </CardTitle>
                <CardAction className="flex items-center gap-2 pr-3">
                  <span className="console-num text-[8px] tracking-wider text-[var(--console-text-faint)]">
                    {doneCount}/{total} VERIFIED
                  </span>
                  <LED on={doneCount === total} color="green" size={5} />
                </CardAction>
              </CardHeader>
              <CardContent className="border-t border-[var(--console-border)] px-3 py-1">
                <ul className="divide-y divide-[var(--console-border)]/60">
                  {GUIDE.acceptance.map((item, i) => {
                    const on = checked[i] ?? false;
                    return (
                      <li key={item}>
                        <button
                          type="button"
                          onClick={() => toggleAcceptance(i)}
                          aria-pressed={on}
                          className="flex min-h-11 w-full items-center gap-3 rounded-sm py-2 text-left transition-colors hover:bg-[var(--console-panel-3)]/40"
                        >
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] border transition-colors ${
                              on
                                ? "border-[var(--sig-green)] bg-[var(--sig-green)]/20 text-[var(--sig-green)]"
                                : "border-[var(--console-border-hi)] text-transparent"
                            }`}
                          >
                            <Check size={13} strokeWidth={3} />
                          </span>
                          <span
                            className={`console-num text-[10px] leading-snug font-semibold ${
                              on ? "text-[var(--sig-green)]" : "text-[var(--console-text-dim)]"
                            }`}
                          >
                            {item}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <p className="border-t border-[var(--console-border)]/60 py-2.5 text-[8.5px] leading-relaxed text-[var(--console-text-faint)]">
                  Tick each target as it measures clean on the bench — the whole box passes
                  only when every line is verified (local checklist, resets on reload).
                </p>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
