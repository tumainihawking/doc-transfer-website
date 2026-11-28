import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import './portrait-easter-egg.css';

const RIPPLE_BEATS = [
  { delay: 0, duration: 900 },
  { delay: 520, duration: 800 },
  { delay: 900, duration: 700 },
  { delay: 1160, duration: 600 },
  { delay: 1340, duration: 460 },
  { delay: 1460, duration: 340 },
  { delay: 1540, duration: 260 },
];
const RIPPLE_TOTAL = Math.max(...RIPPLE_BEATS.map(beat => beat.delay + beat.duration));
const PORTRAIT_SOURCE = '/wang-zihan-portrait.jpeg';
const HIGHLIGHTED_QUOTE = '“努力不是为了万无一失，而是不留遗憾。”';

const PARAGRAPHS = [
  '门铃响起的一刹那，时间仿佛也屏住了呼吸。清晨第一缕阳光刚刚穿透高淳城区揽投部的小窗，邮差孙雷已习惯性地把手里沉甸甸的文件叠好，拨通第一个电话：“您好，您的高考录取通知书马上为您送达！”对他而言，这并非一封寻常的快件。从他手中出发的，是一场青春的终点，也是又一段人生的。',
  '门外负责签收的是王子涵，他甚至还没反应过来，母亲已经冲到门口。第出口前，目光已落在信封上那醒目的四个字——南京大学。那一刻，王子涵的世界像被点亮了一样，母亲笑中带泪地说：“你做到了，真的做到了！”沙发旁的父亲竖起大拇指，但在短暂的沉默后，他只是轻轻拍了拍儿子的肩，“以后就是新的路了。”',
  '看着录取通知书上印刷工整的字迹，王子涵心里翻涌的，是十年背影与无数凌晨灯光的交错。他不是天生的“学神”，从初中开始，他就清楚地定下了“南京大学”这四个字，在同龄人还在纠结兴趣爱好时，他把南大当作唯一的方向。别的小伙伴偶尔会说：“压力太大了，换一个目标不好吗？”而王子涵却在高一暑假偷偷把南大校徽粘贴在书桌前，提醒自己别给退路。',
  '他的成绩也曾起伏，高二那年数学单科一度拖了后腿，仿佛整个人跌进泥潭。那段时间，他选择把所有手机消息“静音”，连体育课也开始拿有机化学刷题。课堂上，他会悄悄盯着讲台上的老师，捕捉每一个瞬间——就是在这些点滴之中，他学会了独自思考和主动提问。每一个深夜母亲推门时，都能看到他还在整理错题本，而父亲则用一杯温热牛奶作为无声的支持。谁也没多说什么，但每个人心里都有一盏灯一直没灭。',
  '“这一年，我最大的变化，是学会和自己较劲。”王子涵坦言，他并不讨厌那些重复和琐碎的日子，“只有把目标变成一种习惯，才能一遍遍熬过去。”他的同桌回忆，有一次南大自主招生测试通知下发时，王子涵反而没表现得格外兴奋，只是低头在草稿本上写下几个字：“努力不是为了万无一失，而是不留遗憾。”',
  '邮差孙雷见惯了各种喜怒哀乐，但每年这个季节，亲手递出“首封”录取通知书总是一种特别的享受。他回忆有一次赶上暴雨，原本可以第二天再送，但一想到对方一家都在“盼”，当晚还是套上雨衣坚持送到。孙雷笑说，把一封信送上门，有时候比送一个快递还沉甸甸，那是被太多家庭寄托的期待。',
  '今年的高招录取渐进高峰，邮政系统为此做足功课，一路护送的不只是信件，更是一个个年轻人长大成人的“成年礼”。每一道流程，哪怕只是一句：“请准备好身份证和准考证”，背后其实是一份深深的敬畏。不止一次，那些孩子签收时会突然红了眼眶，而家长会边拍照边偷偷抹泪——你是否也有过如此难忘的瞬间？',
  '围绕“录取通知书”的争议从未止息——它真有那么重要吗？有老师说，它只是一纸通知，决定不了未来；可也有家长认为，没有一封通知书，孩子可能前途都要改写。甚至有网友在社交平台上感慨：一张快递单，让全家人翻开新的人生章节，值不值？我觉得，重要的永远不是纸张，而是背后十年坚持和无数凌晨的自我打磨——通知书不是奇迹，而是长期愿望的自然结果。',
  '或许，王子涵和千千万万高考学子的经历，就是最有力的答案。那些“人生第一录”的激动、忐忑、甚至片刻的茫然，都是成长路上的独特印记。而高淳区每一位邮差的匆匆身影，也成就了“梦想护航者”的角色，他们见证了无数家庭的笑与泪，也一次次在门口敲响生命新的篇章。',
  '也许你正等待录取结果，或许你也曾在某个清晨打开家门，那一刻的心跳会一直留在记忆深处。高考不是结束，而是一个更广阔世界的请柬。你又为过往的自己留住了什么？你会如何迈出新的第一步？门铃再次响起的时候，属于你的故事，也许才刚刚开始。',
];

function highlightQuote(paragraph, activateSpectrum) {
  const offset = paragraph.indexOf(HIGHLIGHTED_QUOTE);
  if (offset < 0) return paragraph;
  return <>{paragraph.slice(0, offset)}<span className="portrait-quote-panel"><button type="button" className="portrait-quote-trigger" aria-label="开启一分钟炫彩彩蛋" onClick={activateSpectrum}><strong className="portrait-color-quote">{HIGHLIGHTED_QUOTE}</strong></button></span>{paragraph.slice(offset + HIGHLIGHTED_QUOTE.length)}</>;
}

export function PortraitEasterEgg({ reduceMotion, close, activateSpectrum }) {
  const dialog = useRef(null);
  const closeButton = useRef(null);
  const [phase, setPhase] = useState(() => reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'card' : 'ripple');

  useLayoutEffect(() => {
    const node = dialog.current;
    const photo = new Image(); photo.src = PORTRAIT_SOURCE;
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement;
    document.body.style.overflow = 'hidden';
    node.showModal();
    return () => {
      node.close(); document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (phase !== 'ripple') { closeButton.current?.focus({ preventScroll: true }); return; }
    const timer = setTimeout(() => setPhase('card'), RIPPLE_TOTAL);
    return () => clearTimeout(timer);
  }, [phase]);

  return <dialog ref={dialog} className={`portrait-dialog phase-${phase}`} aria-label="人物介绍" aria-busy={phase === 'ripple'}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (phase === 'card' && event.target === event.currentTarget) close(); }}>
    {phase === 'ripple' ? <div className="portrait-ripple-sequence" role="status" aria-label="正在打开人物介绍" style={{ '--portrait-duration': `${RIPPLE_TOTAL}ms` }}>
      <span className="portrait-water-energy" aria-hidden="true" />
      {RIPPLE_BEATS.map(({ duration, delay }, index) => <span key={index} className="water-ripple portrait-water-wave" aria-hidden="true"
        style={{ '--wave-duration': `${duration}ms`, '--wave-delay': `${delay}ms`, '--wave-power': .62 + index * .06,
          '--wave-hue': index * 18, '--wave-color-progress': index / (RIPPLE_BEATS.length - 1) }} />)}
    </div> : <div className="portrait-card">
      <button ref={closeButton} type="button" className="portrait-close" aria-label="关闭人物介绍" onClick={close}><X size={21} strokeWidth={1.6} /></button>
      <div className="portrait-layout">
        <figure className="portrait-photo"><img src={PORTRAIT_SOURCE} alt="王子涵的人物照片" width="1122" height="1402" /></figure>
        <section className="portrait-copy" aria-labelledby="portrait-name">
          <header className="portrait-heading"><h2 id="portrait-name">王子涵</h2></header>
          <article className="portrait-reading" tabIndex={0} aria-label="人物故事">{PARAGRAPHS.map((paragraph, index) => <p key={index}>{highlightQuote(paragraph, activateSpectrum)}</p>)}</article>
        </section>
      </div>
    </div>}
  </dialog>;
}
