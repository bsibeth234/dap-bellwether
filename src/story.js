/**
 * The landing page's film: what Bellwether does, in a few words that fade in, one thought at a time (Brendan Sibeth,
 * 1 January 2027: "it senses. it reads. it answers... for $0.01 a call", "slightly cinematic", "only main facts").
 *
 * It opens on one line, which fades by itself, and the page lands on its headline over the picture of everything Bellwether
 * holds (picture.js). The line stays there, under the headline, for whoever missed it. A scroll, a key or a press ends the opening at once. From there the reader's scroll moves the film,
 * so nothing loops, whatever plays can be ended at once, and no pause
 * control is owed (WCAG 2.2.2). A thought is always whole or on its way in: a reader who stops never stops on a blank.
 * One red line runs through it, in from the left edge: under the opening line, under the picture's marks, under each thought in turn, along the list, and
 * home into the D of DAP. There is only ever one, so it moves, it is never drawn twice.
 *
 * Without a script, or with reduced motion, the thoughts stand one under the other.
 */

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Each word its own span, so each can arrive in its turn. Done in the browser: the HTML carries the plain sentence, because
 * a reader that turns the page into text drops the space between two spans ("Itsenses.", read live on 1 January 2027). Each space stays inside its word's span,
 * for a reader that runs the script first.
 * It stands ahead of the words it splits, so they are split, and the page knows it moves, before the first paint.
 */
const READY = `if(!matchMedia('(prefers-reduced-motion:reduce)').matches)document.documentElement.classList.add('moves');const split=h=>{let i=0;[...h.childNodes].forEach(n=>{if(n.nodeType!==3||!n.data.trim())return;const f=document.createDocumentFragment();n.data.trim().split(' ').forEach((w,k,all)=>{const s=document.createElement('span');s.textContent=k<all.length-1||/\\s$/.test(n.data)?w+' ':w;s.style.setProperty('--i',i++);f.append(s)});n.replaceWith(f)})};`;

/** A line that opens. No box: a rule above it, and the sign at its end. */
export const row = (label, body, id) => `<details class="row" id="${id}"><summary>${esc(label)}<span class="sign" aria-hidden="true"></span></summary><div class="in">${body}</div></details>`;

/**
 * @param {{ say: string[], title: string[], lede: [string, string], links: [string, string][], scene: string, beats: [string, string][] }} reel
 *   the opening line in its two sentences; the page's headline, what stands under it and its links; the picture (or
 *   nothing); then the thoughts, each with its one fact
 */
export const film = ({ say, title, lede, links, scene, beats }) => `<section class="film" aria-label="What Bellwether does" style="--beats:${beats.length + 1}"><script>${READY}</script><div class="screen">
<div class="beat intro on" aria-hidden="true"><div class="say">${say.map(esc).join(' <br>')}</div></div>
<div class="beat pic"><div><h1 id="page-title">${title.map(esc).join(' <br>')}</h1><p class="motto">${say.map(esc).join(' ')}</p><p class="lede">${esc(lede[0])} <span>${esc(lede[1])}</span></p><p class="act">${links.map(([to, label]) => `<a href="${to}">${esc(label)}</a>`).join(' ')}</p></div>
${scene}</div>
<script>split(document.querySelector('.say'));split(document.querySelector('h1'));</script>
${beats.map(([thought, fact]) => `<div class="beat"><h2>${esc(thought)}</h2><p>${esc(fact)}</p></div>`).join('\n')}
</div></section>`;

export const SCRIPT = `{
document.querySelectorAll('.beat h2').forEach(split);
const copy=document.querySelector('.copy');
if(copy&&navigator.clipboard){copy.hidden=false;copy.addEventListener('click',()=>navigator.clipboard.writeText(document.querySelector('.url').textContent).then(()=>{copy.textContent='Copied';setTimeout(()=>{copy.textContent='Copy'},1800)},()=>{}))}
const field=document.querySelector('.marks'),cap=document.getElementById('picture-title');
if(field&&cap){const rest=cap.innerHTML,off=()=>field.querySelector('.at')?.classList.remove('at');const at=e=>{const r=field.getBoundingClientRect(),c=[...field.children].filter(b=>b.offsetWidth),b=c[Math.max(0,Math.min(c.length-1,Math.floor((e.clientX-r.left)/r.width*c.length)))],n=b.children.length;off();b.classList.add('at');cap.textContent=b.dataset.d+': '+(n?n+(n>1?' publications':' publication'):'nothing published')};field.addEventListener('pointermove',at);field.addEventListener('pointerdown',at);field.addEventListener('pointerleave',()=>{off();cap.innerHTML=rest})}
const open=()=>{const d=location.hash.length>1&&document.getElementById(location.hash.slice(1));if(d&&d.matches('details'))d.open=true};
addEventListener('hashchange',open);open();
document.querySelectorAll('a[href^="#"]').forEach(a=>a.addEventListener('click',()=>{const d=document.getElementById(a.hash.slice(1));if(d&&d.matches('details'))d.open=true}));
const reel=document.querySelector('.film'),line=document.querySelector('.line');
if(reel&&line&&document.documentElement.classList.contains('moves')){
const beats=[...reel.querySelectorAll('.beat:not(.intro)')],intro=reel.querySelector('.intro'),pic=reel.querySelector('.pic'),more=document.querySelector('.more'),rows=[...document.querySelectorAll('.row')],mark=document.querySelector('.mark');
let opening=scrollY<4&&!location.hash,now=-1,near=null,goal=null,x=0,y=0,dx=0,dy=0,t0=0,span=2200,asked=false;
const ease=k=>1-Math.pow(1-k,4);
const under=h=>{const r=h.getBoundingClientRect(),w=h.lastElementChild,p=h.parentElement.querySelector('p'),gap=parseFloat(p?getComputedStyle(p).marginTop:getComputedStyle(h).fontSize);return[r.left+w.offsetLeft-h.offsetLeft+w.offsetWidth,r.bottom+gap*.42]};
const place=()=>{const H=innerHeight;if(opening)return[intro,...under(intro.firstElementChild)];const r=reel.getBoundingClientRect(),run=r.height-H;
const k=Math.max(0,Math.min(beats.length-1,Math.floor(-r.top/run*beats.length)));
if(k!==now){now=k;beats.forEach((b,i)=>{b.classList.toggle('on',i===k);b.classList.toggle('past',i<k)})}
const m=mark.getBoundingClientRect();
if(m.top+m.height/2<H-12)return[mark,m.left+2,m.top+m.height/2];
if(more.getBoundingClientRect().top<H*.35){const d=near||rows.find(o=>o.getBoundingClientRect().top>H*.16)||rows.at(-1),q=d.getBoundingClientRect();return[d,q.right,q.top]}
const home=beats[k].querySelector('.home');if(home){const q=home.getBoundingClientRect();return[pic,q.left+2,q.top+q.height/2]}
if(beats[k]===pic)return[pic,...under(pic.querySelector('h1'))];
return[beats[k],...under(beats[k].firstElementChild)]};
const draw=t=>{asked=false;const[g,gx,gy]=place();
if(g!==goal){if(goal){dx=x-gx;dy=y-gy;span=g===pic?1900:1150}else{dx=-gx;dy=0}goal=g;t0=t}
const k=Math.min(1,(t-t0)/span),e=1-ease(k);x=gx+dx*e;y=gy+dy*e;
line.style.transform='translate3d(0,'+y+'px,0) translateY(-50%) scaleX('+Math.max(0,x)/innerWidth+')';
if(k<1)ask()};
const ask=()=>{if(!asked){asked=true;requestAnimationFrame(draw)}};
const to=b=>{const r=reel.getBoundingClientRect();scrollTo(0,scrollY+r.top+(r.height-innerHeight)*(beats.indexOf(b)+.5)/beats.length)};
pic?.querySelectorAll('input').forEach(i=>i.addEventListener('focus',()=>{if(!pic.classList.contains('on'))to(pic)}));
rows.forEach(d=>{const on=()=>{near=d;ask()},off=()=>{if(near===d){near=null;ask()}};const q=d.firstElementChild;q.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')on()});q.addEventListener('pointerleave',off);q.addEventListener('focus',on);q.addEventListener('blur',off)});
const land=()=>{if(!opening)return;opening=false;intro.classList.remove('on');intro.classList.add('past');document.documentElement.classList.add('landed');ask()};
const play=()=>{if(document.hidden)return;document.removeEventListener('visibilitychange',play);document.documentElement.classList.add('play');setTimeout(land,3800)};
if(opening){['keydown','pointerdown'].forEach(e=>addEventListener(e,land,{once:true,passive:true}));document.addEventListener('visibilitychange',play);play()}else{opening=true;land()}
addEventListener('scroll',()=>{near=null;if(scrollY>24)land();ask()},{passive:true});addEventListener('resize',ask);
new ResizeObserver(ask).observe(document.body);
(document.fonts?document.fonts.ready:Promise.resolve()).then(ask);
}
}`;
