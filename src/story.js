/**
 * The landing page's film: what Bellwether does, in a few words that fade in, one thought at a time (Brendan Sibeth,
 * 1 January 2027: "it senses. it reads. it answers... for $0.01 a call", "slightly cinematic", "only main facts").
 *
 * The reader's scroll moves the film, so nothing plays by itself for more than the title's three seconds and no pause
 * control is owed (WCAG 2.2.2). A thought is always whole or on its way in: a reader who stops never stops on a blank.
 * One red line runs through it, in from the left edge: under the title, under each thought in turn, along the list, and
 * home into the D of DAP. There is only ever one, so it moves, it is never drawn twice.
 *
 * Without a script, or with reduced motion, the thoughts stand one under the other.
 */

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Each word its own span, so each can arrive in its turn. Done in the browser: the HTML carries the plain sentence, because
 * a reader that turns the page into text drops the space between two spans ("Itsenses.", read live on 1 January 2027). Each space stays inside its word's span,
 * for a reader that runs the script first.
 * It stands right after the title, so the title is split before it is first painted.
 */
export const SPLIT = `const split=h=>{let i=0;[...h.childNodes].forEach(n=>{if(n.nodeType!==3||!n.data.trim())return;const f=document.createDocumentFragment();n.data.trim().split(' ').forEach((w,k,all)=>{const s=document.createElement('span');s.textContent=k<all.length-1||/\\s$/.test(n.data)?w+' ':w;s.style.setProperty('--i',i++);f.append(s)});n.replaceWith(f)})};split(document.querySelector('h1'));`;

/** A line that opens. No box: a rule above it, and the sign at its end. */
export const row = (label, body, id) => `<details class="row" id="${id}"><summary>${esc(label)}<span class="sign" aria-hidden="true"></span></summary><div class="in">${body}</div></details>`;

/** @param {[string, string][]} beats the thought, and the one fact under it */
export const film = (beats) => `<section class="film" aria-label="What it does" style="--beats:${beats.length}"><div class="screen">
${beats.map(([say, fact], i) => `<div class="beat${i ? '' : ' on'}"><h2>${esc(say)}</h2><p>${esc(fact)}</p></div>`).join('\n')}
</div></section>`;

export const SCRIPT = `{
document.querySelectorAll('.beat h2').forEach(split);
const copy=document.querySelector('.copy');
if(copy&&navigator.clipboard){copy.hidden=false;copy.addEventListener('click',()=>navigator.clipboard.writeText(document.querySelector('.url').textContent).then(()=>{copy.textContent='Copied';setTimeout(()=>{copy.textContent='Copy'},1800)},()=>{}))}
const open=()=>{const d=location.hash.length>1&&document.getElementById(location.hash.slice(1));if(d&&d.matches('details'))d.open=true};
addEventListener('hashchange',open);open();
document.querySelectorAll('a[href^="#"]').forEach(a=>a.addEventListener('click',()=>{const d=document.getElementById(a.hash.slice(1));if(d&&d.matches('details'))d.open=true}));
const reel=document.querySelector('.film'),line=document.querySelector('.line');
if(reel&&line&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
document.documentElement.classList.add('moves');
const beats=[...reel.querySelectorAll('.beat')],title=document.querySelector('h1'),more=document.querySelector('.more'),rows=[...document.querySelectorAll('.row')],mark=document.querySelector('.mark');
let now=-2,near=null,goal=null,x=0,y=0,dx=0,dy=0,t0=0,span=2200,asked=false;
const ease=k=>1-Math.pow(1-k,4);
const under=h=>{const r=h.getBoundingClientRect(),w=h.lastElementChild,gap=parseFloat(getComputedStyle(h.parentElement.querySelector('p')).marginTop);return[r.left+w.offsetLeft-h.offsetLeft+w.offsetWidth,r.bottom+gap*.42]};
const place=()=>{const H=innerHeight,r=reel.getBoundingClientRect(),run=r.height-H;
const k=r.top>H*.45?-1:Math.max(0,Math.min(beats.length-1,Math.floor(-r.top/run*beats.length)));
if(k!==now){now=k;beats.forEach((b,i)=>{b.classList.toggle('on',i===k);b.classList.toggle('past',i<k)})}
const m=mark.getBoundingClientRect();
if(m.top+m.height/2<H-12)return[mark,m.left+2,m.top+m.height/2];
if(more.getBoundingClientRect().top<H*.35){const d=near||rows.find(o=>o.getBoundingClientRect().top>H*.16)||rows.at(-1),q=d.getBoundingClientRect();return[d,q.right,q.top]}
return k<0?[title,...under(title)]:[beats[k],...under(beats[k].firstElementChild)]};
const draw=t=>{asked=false;const[g,gx,gy]=place();
if(g!==goal){if(goal){dx=x-gx;dy=y-gy;span=1150}else{dx=-gx;dy=0}goal=g;t0=t}
const k=Math.min(1,(t-t0)/span),e=1-ease(k);x=gx+dx*e;y=gy+dy*e;
line.style.transform='translate3d(0,'+y+'px,0) translateY(-50%) scaleX('+Math.max(0,x)/innerWidth+')';
if(k<1)ask()};
const ask=()=>{if(!asked){asked=true;requestAnimationFrame(draw)}};
rows.forEach(d=>{const on=()=>{near=d;ask()},off=()=>{if(near===d){near=null;ask()}};const q=d.firstElementChild;q.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')on()});q.addEventListener('pointerleave',off);q.addEventListener('focus',on);q.addEventListener('blur',off)});
addEventListener('scroll',()=>{near=null;ask()},{passive:true});addEventListener('resize',ask);
new ResizeObserver(ask).observe(document.body);
(document.fonts?document.fonts.ready:Promise.resolve()).then(ask);
}
}`;
