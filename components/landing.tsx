"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUpRight, Bot, Box, CloudRain, Eye, FlaskConical, Globe2, Languages, Lightbulb, Pause, Phone, Play, Share2, Wind } from "lucide-react";
import BookDemoButton from "@/components/book-demo";
import LegacyExplorerLink from "@/components/legacy-explorer-link";
import enJson from "@/app/i18n/en.json";
import zhJson from "@/app/i18n/zh.json";
import styles from "@/app/showcase.module.css";
import { assetUrl } from "@/lib/asset-url";
import { applyLandingLanguage, getLandingLanguage, type LandingLanguage } from "@/lib/landing-language";

type Dict = typeof enJson;
type DescriptionSegment = { text?: string; link?: { label: string; href: string } };

const dictionaries: Record<LandingLanguage, Dict> = { en: enJson, zh: zhJson as unknown as Dict };

function HeroFlyover({ copy }: { copy: Dict["hero"] }) {
  const player = useRef<HTMLVideoElement>(null);
  const [motion, setMotion] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      if (preference.matches) setPlaying(false);
      setMotion(!preference.matches);
    };
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  if (!motion || failed) {
    return <Image className={styles.campusArt} src="/showcase/campus-hero.webp" alt={copy.artImageAlt} width={900} height={442} unoptimized priority />;
  }
  const label = playing ? copy.pauseFlyover : copy.playFlyover;
  return <>
    <video ref={player} className={styles.campusArt} autoPlay muted loop playsInline preload="metadata"
      poster="/showcase/drone-flyover-poster.webp" aria-label={copy.flyoverAlt}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onError={event => { if (event.target === event.currentTarget) setFailed(true); }}>
      <source src={assetUrl("/showcase/drone-flyover.webm")} type="video/webm" />
      <source src={assetUrl("/showcase/drone-flyover.mp4")} type="video/mp4" onError={() => setFailed(true)} />
    </video>
    <button type="button" className={styles.flyoverControl} aria-label={label} title={label} onClick={() => {
      const video = player.current;
      if (!video) return;
      if (video.paused) void video.play().catch(() => {});
      else video.pause();
    }}>
      {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
    </button>
  </>;
}

const capabilityIcons = [Box, FlaskConical, Globe2, Wind, Lightbulb];

const projectMeta = [
  { href: "https://github.com/1155194577/3d-print" },
  { href: "/explore", image: "/showcase/campus-map.webp" },
  { href: "https://github.com/1155194577/py-touch-mapper-hk", image: "/showcase/hkstp-tactile.webp" },
  { href: "/wind-turbine" },
  { href: "/light-mask" },
  { href: "/acoustic-metasurface" },
];

const goalHrefs: Record<number, string> = {
  9: "https://sdgs.un.org/goals/goal9",
  11: "https://sdgs.un.org/goals/goal11",
  12: "https://sdgs.un.org/goals/goal12",
};

function Wordmark() {
  return (
    <span className={styles.wordmark}>
      <Image src="/showcase/potato.svg" alt="" width={34} height={34} unoptimized />
      meshPotato
    </span>
  );
}

function RichText({ segments }: { segments: DescriptionSegment[] }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.link ? (
          <a key={index} href={segment.link.href}>{segment.link.label}</a>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

function TextWithLink({ text, link }: { text: string; link: { label: string; href: string } }) {
  const at = text.indexOf(link.label);
  if (at === -1) {
    return (
      <>
        {text} <a href={link.href}>{link.label}</a>
      </>
    );
  }
  return (
    <>
      {text.slice(0, at)}
      <a href={link.href}>{link.label}</a>
      {text.slice(at + link.label.length)}
    </>
  );
}

export default function LandingPage() {
  const [lang, setLang] = useState<LandingLanguage | null>(null);
  const language = lang ?? "en";
  const t = dictionaries[language];

  useEffect(() => {
    setLang(getLandingLanguage(window));
  }, []);

  useEffect(() => {
    if (lang) return applyLandingLanguage(document.documentElement, window, lang);
  }, [lang]);

  return (
    <div className={styles.site} id="top">
      <LegacyExplorerLink />
      <a className={styles.skipLink} href="#main">{t.header.skipLink}</a>
      <header className={styles.header}>
        <div className={styles.container}>
          <div className={styles.headerInner}>
            <a href="#top" aria-label={t.header.home}><Wordmark /></a>
            <nav className={styles.nav} aria-label={t.nav.label}>
              <a href="#capabilities">{t.nav.capabilities}</a>
              <a href="#work">{t.nav.work}</a>
              <a href="#sustainability">{t.nav.sustainability}</a>
            </nav>
            <div className={styles.headerActions}>
              <button
                type="button"
                className={styles.langSwitch}
                onClick={() => setLang(current => (current === "zh" ? "en" : "zh"))}
                aria-label={t.langSwitch.aria}
              >
                <Languages size={15} aria-hidden="true" />
                {t.langSwitch.to}
              </button>
              <BookDemoButton variant="primary" copy={t.demo} language={language} />
              <a href="tel:+85295165785" className={styles.headerLink}>{t.header.getInTouch} <Phone size={15} aria-hidden="true" /></a>
            </div>
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        <section className={`${styles.container} ${styles.hero}`} aria-labelledby="intro-title">
          <div className={styles.heroCopy}>
            <p className={styles.kicker}>{t.hero.kicker}</p>
            <h1 id="intro-title">{t.hero.title} <em>{t.hero.titleEmphasis}</em></h1>
            <p className={styles.heroLead}>{t.hero.lead}</p>
            <div className={styles.heroActions}>
              <a className={styles.primaryLink} href="#work">{t.hero.exploreWork} <ArrowDown size={17} aria-hidden="true" /></a>
              <BookDemoButton copy={t.demo} language={language} />
              <Link className={styles.textLink} href="/printing-agent" prefetch={false}>{t.hero.printingAgent} <Bot size={16} aria-hidden="true" /></Link>
              <Link className={styles.textLink} href="/vi-heat" prefetch={false}>{t.hero.viHeat} <Eye size={16} aria-hidden="true" /></Link>
              <Link className={styles.textLink} href="/sponge" prefetch={false}>{t.hero.sponge} <CloudRain size={16} aria-hidden="true" /></Link>
              <a className={styles.textLink} href="#sustainability">{t.hero.commitment} <ArrowRight size={16} aria-hidden="true" /></a>
            </div>
          </div>
          <figure className={styles.heroArt}>
            <figcaption className={styles.artCaption}><span><i /> {t.hero.artCaption}</span><span>{t.hero.artFigure}</span></figcaption>
            <div className={styles.artStage}>
              <HeroFlyover copy={t.hero} />
              <div className={styles.tactileInset}>
                <Image src="/showcase/hkstp-tactile.webp" alt={t.hero.tactileAlt} width={192} height={121} unoptimized />
                <span>{t.hero.tactileLabel}</span>
              </div>
            </div>
            <div className={styles.artFooter}><span>{t.hero.artFooter}</span><a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a><a href="https://github.com/1155194577/campus-digital-twin/blob/main/DATA-LICENSE.md">{t.hero.landsdCredit}</a></div>
          </figure>
        </section>

        <section id="capabilities" className={`${styles.container} ${styles.section}`} aria-labelledby="capabilities-title">
          <div className={styles.sectionHeading}>
            <div><p className={styles.kicker}>{t.capabilities.kicker}</p><h2 id="capabilities-title">{t.capabilities.title}</h2></div>
            <p>{t.capabilities.intro}</p>
          </div>
          <div className={styles.capabilityGrid}>
            {t.capabilities.items.map((item, index) => {
              const Icon = capabilityIcons[index];
              return (
                <article className={styles.capability} key={item.title}>
                  <Icon size={26} strokeWidth={1.65} aria-hidden="true" />
                  <h3>{item.title}</h3>
                  <p>{item.description}</p>
                  <ul>{item.specialties.map(specialty => <li key={specialty}>{specialty}</li>)}</ul>
                </article>
              );
            })}
          </div>
        </section>

        <section id="work" className={styles.work} aria-labelledby="work-title">
          <div className={`${styles.container} ${styles.section}`}>
            <div className={styles.sectionHeading}>
              <div><p className={styles.kicker}>{t.work.kicker}</p><h2 id="work-title">{t.work.title}</h2></div>
              <p>{t.work.intro}</p>
            </div>
            <div className={styles.projectGrid}>
              {t.work.items.map((project, index) => {
                const meta = projectMeta[index];
                return (
                  <article className={styles.project} key={project.title}>
                    {meta.image ? (
                      <figure className={styles.projectArt}>
                        <Image src={meta.image} alt="" width={480} height={300} unoptimized />
                        <figcaption>{project.imageLabel} · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a></figcaption>
                      </figure>
                    ) : (
                      <figure className={styles.projectArt}>
                        <div className={styles.workflow}>
                          <p>{project.process ? project.process.title : t.work.processTitle}</p>
                          <ol>{(project.process ? project.process.steps : t.work.processSteps).map(step => <li key={step}>{step}</li>)}</ol>
                        </div>
                        <figcaption>{project.process ? project.process.caption : t.work.processCaption}</figcaption>
                      </figure>
                    )}
                    <div className={styles.projectCopy}>
                      <p className={styles.projectCategory}>{project.category}</p>
                      <h3>{project.title}</h3>
                      <p><RichText segments={project.description} /></p>
                      {meta.href.startsWith("/")
                        ? <Link className={styles.textLink} href={meta.href} prefetch={false}>{project.action} <ArrowRight size={16} aria-hidden="true" /></Link>
                        : <a className={styles.textLink} href={meta.href}>{project.action} <ArrowUpRight size={16} aria-hidden="true" /></a>}
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="sustainability" className={styles.sustainability} aria-labelledby="sustainability-title">
          <div className={`${styles.container} ${styles.section}`}>
            <div className={styles.sectionHeading}>
              <div><p className={styles.kicker}>{t.sustainability.kicker}</p><h2 id="sustainability-title">{t.sustainability.title}</h2></div>
              <p><TextWithLink text={t.sustainability.intro} link={t.sustainability.introLink} /></p>
            </div>
            <div className={styles.goalGrid}>
              {t.sustainability.items.map(goal => (
                <article className={styles.goal} key={goal.number}>
                  <Image className={styles.goalIcon} src={`/showcase/sdg-${goal.number}.jpg`} alt={`${t.sustainability.goalAlt} ${goal.number}${lang === "zh" ? `：${goal.title}` : ""}`} width={112} height={112} unoptimized />
                  <h3><a href={goalHrefs[goal.number]}>{goal.title} <ArrowUpRight size={16} aria-hidden="true" /></a></h3>
                  <p>{goal.description}</p>
                </article>
              ))}
            </div>
            <p className={styles.goalNote}>{t.sustainability.note} <a href={t.sustainability.noteLink.href}>{t.sustainability.noteLink.label}</a>.</p>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={`${styles.container} ${styles.footerInner}`}>
          <a href="#top" aria-label={t.header.home}><Wordmark /></a>
          <a className={styles.textLink} href="tel:+85295165785"><Phone size={16} aria-hidden="true" /> +852 9516 5785</a>
          <div className={styles.social}>
            <button className={styles.socialButton} type="button" aria-describedby="social-note" disabled>
              <Share2 size={16} aria-hidden="true" /> {t.footer.social}
            </button>
            <span id="social-note">{t.footer.socialNote}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
