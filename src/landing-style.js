/** The landing page's styles: the 2027 brand. White, Inter, a great deal of room. One red line, which moves (story.js). */
export const STYLE = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--white);color:var(--ink);font-family:var(--sans);font-size:17px;line-height:1.5;-webkit-font-smoothing:antialiased}
a{color:inherit;text-underline-offset:.25em;text-decoration-thickness:1px}
a:focus-visible,summary:focus-visible,button:focus-visible{outline:2px solid var(--ink);outline-offset:6px}
p{margin:0}
.wrap{width:100%;padding-left:var(--side);padding-right:var(--side)}
:root{--side:clamp(24px,6vw,112px);--slow:cubic-bezier(.22,.7,.2,1)}
h1,h2{margin:0;font-family:var(--display);font-weight:500;letter-spacing:-.045em;line-height:1}
h1 span,h2 span{display:inline-block;white-space:pre}
h3{margin:0;font-size:17px;font-weight:500}
.muted,.note{color:var(--muted)}

.top{position:absolute;inset:0 0 auto;display:flex;justify-content:space-between;align-items:baseline;padding-top:clamp(24px,3.4vw,44px)}
.top p{font-weight:500}
.top a,.copy{display:inline-block;padding:10px 0;margin:-10px 0;text-decoration:none;color:var(--muted);transition:color .4s}
.top a:hover,.copy:hover{color:var(--ink)}

.title{min-height:100svh;display:flex;flex-direction:column;justify-content:center;padding-top:96px;padding-bottom:64px}
h1{font-size:clamp(28px,9.7vw,172px)}
.title p{margin-top:clamp(44px,5vw,84px);max-width:26em;text-wrap:balance;font-size:clamp(20px,2vw,32px);letter-spacing:-.02em;line-height:1.35;color:var(--muted)}

.beat{min-height:72svh;display:flex;flex-direction:column;justify-content:center;padding:0 var(--side)}
.beat h2{font-size:clamp(68px,15.5vw,300px);letter-spacing:-.055em;line-height:.95}
.beat p{margin-top:clamp(44px,5vw,84px);max-width:24em;font-size:clamp(20px,2vw,32px);letter-spacing:-.02em;line-height:1.35;color:var(--muted);text-wrap:balance}

.more{padding-top:clamp(96px,16vh,200px)}
.row{border-top:1px solid var(--hairline)}
.row>summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:32px;padding:clamp(20px,2vw,30px) 0;font-family:var(--display);font-weight:500;font-size:clamp(24px,2.7vw,42px);letter-spacing:-.036em;line-height:1.15;transition:color .4s}
.row>summary::-webkit-details-marker{display:none}
.more:has(summary:hover) summary:not(:hover){color:var(--muted)}
.sign{position:relative;flex:none;width:20px;height:20px}
.sign::before,.sign::after{content:"";position:absolute;left:0;top:9.25px;width:20px;height:1.5px;background:currentColor;transition:transform .7s var(--slow)}
.sign::after{transform:rotate(90deg)}
.row[open] .sign::after{transform:none}
.in{padding:4px 0 clamp(36px,4vw,60px);max-width:62rem}
.in>*+*{margin-top:16px}
.in>p{max-width:42rem}
.in strong{font-weight:500}
.in>ul.asks,.in>ol.steps{margin-top:16px}
:root{interpolate-size:allow-keywords}
.row::details-content{block-size:0;opacity:0;overflow:clip;transition:block-size .7s var(--slow),opacity .7s,content-visibility .7s allow-discrete}
.row[open]::details-content{block-size:auto;opacity:1}

.asks{list-style:none;margin:0;padding:0}
.asks li{display:grid;grid-template-columns:repeat(auto-fit,minmax(15rem,1fr));gap:0 24px;padding:8px 0}
.asks strong{overflow-wrap:anywhere}
.asks span,.feed,dd{color:var(--muted)}
.jurs{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr));gap:32px 40px}
.jur h3{color:var(--muted);font-weight:400}
ul.feeds{list-style:none;margin:8px 0 0;padding:0}
ul.feeds li{padding:6px 0}
.reg{display:block;font-weight:500}
.feed,.note{font-size:15px}
.note{max-width:42rem}
.connect{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 32px}
.in>.connect .url{font-size:clamp(20px,2vw,30px);font-weight:500;letter-spacing:-.025em;overflow-wrap:anywhere;user-select:all}
.copy{font:inherit;background:none;border:0;cursor:pointer;min-height:44px}
ol.steps{margin:0;padding:0 0 0 1.3em;max-width:42rem}
ol.steps li{padding:5px 0 5px 6px}
dl{margin:0;max-width:46rem}
dt{font-weight:500;padding-top:14px}
dd{margin:4px 0 0;font-size:15px}
/* The kit draws the mark's own line a twelfth of its height: the travelling line is exactly that, and on the same centre. */
:root{--mark:72px}
.line{position:fixed;left:0;top:0;width:100%;height:calc(var(--mark)/12);background:var(--red);transform-origin:0 50%;transform:scaleX(0);pointer-events:none;z-index:2;will-change:transform}
.end{position:relative;margin-top:clamp(110px,20vh,240px);display:flex;justify-content:flex-end}
.mark{display:block}
.mark img{display:block;height:var(--mark);width:auto}
.tail{position:absolute;left:0;right:calc(var(--side) + var(--mark)*2.583 - 2px);top:calc(50% - var(--mark)/24);height:calc(var(--mark)/12);background:var(--red)}
.moves .tail{display:none}
footer{padding-bottom:clamp(40px,5vw,72px);font-size:15px;color:var(--muted)}
.small{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 48px;margin-top:36px}
@media (max-width:640px){:root{--mark:48px}}

@media (prefers-reduced-motion:no-preference){
  h1 span{animation:arrive 1.5s calc(.25s + var(--i)*.17s) var(--slow) both}
  .title p{animation:arrive 1.5s 1.45s var(--slow) both}
  .top{animation:clear 1.4s 1.6s both}
  @keyframes arrive{from{opacity:0;filter:blur(14px);transform:translateY(.16em)}}
  @keyframes clear{from{opacity:0}}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after,*::details-content{transition:none!important}}

.moves .film{height:calc(100svh + var(--beats)*62svh)}
.moves .screen{position:sticky;top:0;height:100svh;overflow:clip}
.moves .beat{position:absolute;inset:0;min-height:0}
.moves .beat span,.moves .beat p{opacity:0;filter:blur(18px);transform:translateY(.1em) scale(1.03);transform-origin:0 60%;transition:opacity .45s,filter .45s,transform .6s}
.moves .beat.past span,.moves .beat.past p{transform:translateY(-.08em)}
.moves .beat.on span,.moves .beat.on p{opacity:1;filter:none;transform:none;transition:opacity 1.3s var(--d) var(--slow),filter 1.3s var(--d) var(--slow),transform 1.7s var(--d) var(--slow)}
.beat span{--d:calc(.3s + var(--i)*.2s)}
.beat p{--d:.95s}
`;
