"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Copy, Download, Eye, Grip, LoaderCircle, TriangleAlert } from "lucide-react";
import { brailleToAscii, translateToCantoneseBraille, UNSUPPORTED_CELLS, type JyutpingLookup } from "@/lib/cantonese-braille";

const SAMPLE = "廣東話點字係一套拼音文字。「學」字讀 hok6，寫成三點；用呢個翻譯器，打中文字就出點字。";

type Readings = Record<string, string>;

export default function BraillePage() {
  const [text, setText] = useState(SAMPLE);
  const [readings, setReadings] = useState<Readings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [showJyutping, setShowJyutping] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch("/data/cantonese-jyutping.json")
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(data => setReadings(data.readings))
      .catch(() => setLoadError("The Jyutping dictionary could not be loaded."));
  }, []);

  const lookup = useMemo<JyutpingLookup>(() => char => readings?.[char] ?? null, [readings]);
  const result = useMemo(
    () => (readings ? translateToCantoneseBraille(text, lookup) : null),
    [text, readings, lookup],
  );

  const download = (content: string, filename: string, type: string) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const copy = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result.braille);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const cellCount = result ? Array.from(result.braille).filter(cell => cell !== "\n").length : 0;

  return (
    <div className="pa-page br-page">
      <header className="pa-header">
        <Link className="pa-home" href="/"><ArrowLeft size={14} aria-hidden="true" /> meshPotato</Link>
        <div className="pa-title">
          <h1><Grip size={18} aria-hidden="true" /> Cantonese braille translator <span lang="zh-Hant">粵語點字翻譯器</span></h1>
          <p>Type Chinese on the left, read Hong Kong Cantonese braille (粵語點字) on the right, then export it.</p>
        </div>
      </header>
      <div className="br-panel">
        <section className="br-toolbar" aria-label="Translator controls">
          <span className="br-status" role="status">
            {loadError ? <><TriangleAlert size={13} aria-hidden="true" /> {loadError}</> :
              readings ? <>{Object.keys(readings).length.toLocaleString()} characters loaded</> :
                <><LoaderCircle className="pa-spinner" size={13} aria-hidden="true" /> Loading dictionary…</>}
          </span>
          <button type="button" className="sim-button" aria-pressed={showJyutping} disabled={!result} onClick={() => setShowJyutping(on => !on)}>
            <Eye size={15} aria-hidden="true" />
            {showJyutping ? "Hide Jyutping" : "Show Jyutping"}
          </button>
          <button type="button" className="sim-button" disabled={!result} onClick={copy}>
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {copied ? "Copied" : "Copy braille"}
          </button>
          <button type="button" className="sim-button" disabled={!result} onClick={() => download(result!.braille, "cantonese-braille.txt", "text/plain;charset=utf-8")}>
            <Download size={15} aria-hidden="true" />
            .txt
          </button>
          <button type="button" className="sim-button" disabled={!result} onClick={() => download(brailleToAscii(result!.braille), "cantonese-braille.brf", "text/plain")}>
            <Download size={15} aria-hidden="true" />
            .brf
          </button>
        </section>
        {result && result.unknown.length > 0 && (
          <p className="br-warning" role="status">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>Unsupported characters replaced with <span className="braille-text">{UNSUPPORTED_CELLS}</span> ({result.unknown.length}): {result.unknown.slice(0, 40).join(" ")}</span>
          </p>
        )}
        <div className="br-grid">
          <label className="br-pane">
            <span className="br-pane-label">中文 Chinese</span>
            <textarea
              className="br-textarea"
              value={text}
              onChange={event => setText(event.target.value)}
              placeholder="輸入中文…"
              spellCheck={false}
              lang="zh-Hant"
            />
          </label>
          <div className="br-pane">
            <span className="br-pane-label">點字 Braille{result ? ` · ${Array.from(text.replace(/\s/g, "")).length} chars · ${cellCount} cells` : ""}</span>
            <div className="br-output braille-text" lang="zh-Hant" aria-label="Cantonese braille output">
              {!result ? "…" : showJyutping ? result.segments.map((segment, index) => (
                <span key={index} className={segment.jyutping ? "br-segment" : "br-segment br-latin"}>
                  {segment.kind === "newline" ? "\n" : segment.kind === "syllable" ? (
                    <>
                      {segment.cells}
                      <small>{segment.jyutping}</small>
                    </>
                  ) : segment.cells}
                </span>
              )) : result.braille}
            </div>
          </div>
        </div>
        <p className="sim-note">
          Braille follows Hong Kong Cantonese Braille (粵語點字): each syllable combines an initial (if present),
          a rime and a tone mark; tones 1 and 7 stay unmarked, tones 4 and 9 share one cell, and checked (-p/-t/-k) syllables only
          mark tones 8 and 9. j- is dropped before -i/-im/-in/-iu/-yu/-yun/-yut and w- before -u/-ui/-un/-ut, and a
          one-cell syllable is padded with a blank so every character keeps at least two cells. The .brf export is
          standard North American Braille ASCII for embossers and refreshable displays.
        </p>
        <p className="sim-note br-caveat">
          Readings come from a per-character dictionary (first reading only), so 多音字 and colloquial tone changes
          (變調) may need manual correction; proofread against the Jyutping view before embossing.
        </p>
        <details className="br-reference">
          <summary>Reference 參考</summary>
          <ol>
            <li>The mapping was cross-checked against the four Jyutping→braille differences documented in <a href="https://canto.hk/2025/08/making-cantonese-braille-font/">The Making of Cantonese Font Braille Edition 粵語字體點字版製作誌 (canto.hk, 2025)</a>, including the 學 hok6 = <span className="braille-text">⠓⠻⠄</span> = machine code <code>h]&apos;</code> example.</li>
            <li><a href="https://en.wikipedia.org/wiki/Cantonese_Braille">Cantonese Braille — Wikipedia</a> and <a href="https://unesdoc.unesco.org/ark:/48224/pf0000222529">UNESCO, World Braille Usage, 3rd edition (2013)</a> for the overall syllable structure.</li>
            <li><a href="https://github.com/liblouis/liblouis/blob/master/tables/zh-hk.ctb">liblouis zh-hk.ctb</a> provides a cross-check for Cantonese braille cells. This translator derives cells from Jyutping rather than copying the table&rsquo;s character-specific readings.</li>
            <li>Character readings are a generated snapshot of <a href="https://www.npmjs.com/package/to-jyutping">to-jyutping</a> (<a href="/data/cantonese-jyutping-LICENSE.txt">BSD-2-Clause</a>, Cantonese Computational Linguistics Infrastructure Development Workgroup), covering 30,198 characters including simplified forms and extension-plane characters; regenerate with <code>node scripts/build_cantonese_braille_dict.mjs</code>.</li>
            <li>Punctuation cells follow the conventions used by the 亮點-style machine codes and the b2j 點字轉粵拼 tool; sentence-final marks and quotes are padded with blank cells so they cannot be read as initials or rimes.</li>
          </ol>
        </details>
      </div>
    </div>
  );
}
