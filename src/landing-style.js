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
.top p{font-weight:500;font-size:19px;letter-spacing:-.015em}
.top nav{display:flex;gap:28px}
.top{z-index:3}
.top a,.copy{display:inline-block;padding:10px 0;margin:-10px 0;text-decoration:none;color:var(--muted);transition:color .4s}
.top a:hover,.copy:hover{color:var(--ink)}


.beat{min-height:72svh;display:flex;flex-direction:column;justify-content:center;padding:0 var(--side)}
.pic{min-height:100svh}
.say{font-family:var(--display);font-weight:500;letter-spacing:-.045em;line-height:1.06;font-size:clamp(32px,4.6vw,76px)}
.say span{display:inline-block;white-space:pre}
html:not(.moves) .intro{display:none}
h1{font-size:clamp(34px,min(5.2vw,8.6vh),84px);line-height:1.06;letter-spacing:-.04em}
.beat h2{font-size:clamp(46px,7vw,116px)}
.beat p{margin-top:clamp(40px,3.8vw,60px);max-width:28em;font-size:clamp(18px,1.35vw,22px);letter-spacing:-.012em;line-height:1.45;color:var(--muted);text-wrap:balance}

/* The picture: one mark a publication. --mark is the DAP mark's height, so its own line is the travelling line's. */
.pic{justify-content:space-between;padding-top:clamp(72px,13.5vh,136px);padding-bottom:clamp(14px,2.6vh,28px)}
.beat .motto{margin-top:clamp(10px,2vh,22px);max-width:none;font-size:clamp(17px,1.6vw,25px);font-weight:500;letter-spacing:-.015em;color:var(--ink)}
.beat .lede{margin-top:clamp(4px,.8vh,8px);max-width:40em;font-size:clamp(16px,1.3vw,20px);text-wrap:pretty}
.beat .act{display:flex;flex-wrap:wrap;gap:0 32px;margin-top:clamp(4px,1.4vh,16px);max-width:none;font-size:17px;color:var(--ink)}
.act a{font-weight:500;padding:8px 0}
.foot{display:flex;justify-content:space-between;gap:8px 40px;margin-top:clamp(6px,1.4vh,16px);font-size:15px;color:var(--muted)}
.picture{margin:0}
.picture-head{display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:10px 40px}
.picture figcaption{color:var(--muted)}
.picture figcaption strong{font-weight:500;color:var(--ink)}
.who{display:flex;flex-wrap:wrap;gap:4px 22px;border:0;margin:0;padding:0}
.who label{cursor:pointer;position:relative}
.who input{position:absolute;opacity:0;pointer-events:none}
.who span{display:block;padding:6px 0 4px;color:var(--muted);border-bottom:1px solid transparent;transition:color .3s}
.who em{font-style:normal;font-feature-settings:"tnum"}
.who label:hover span{color:var(--ink)}
.who input:checked+span{color:var(--ink);border-color:var(--ink)}
.who input:focus-visible+span{outline:2px solid var(--ink);outline-offset:4px}
.field{--end:calc(var(--side) + var(--mark)*2.583);--tall:clamp(118px,23vh,240px);position:relative;height:calc(var(--mark)/2 + var(--tall) + 44px);margin:clamp(8px,1.6vh,20px) calc(var(--side)*-1) 0}
.marks{position:absolute;left:0;right:calc(var(--end) + 12px);bottom:calc(36px + var(--mark)/24 + 4px);height:var(--tall);display:grid;grid-template-rows:100%;grid-template-columns:repeat(var(--days),minmax(0,1fr));align-items:end;touch-action:pan-y}
.marks b{display:flex;flex-direction:column-reverse;gap:3px;align-items:center;justify-content:flex-start;height:100%;min-width:0}
.marks i{display:block;flex:0 1 clamp(10px,1.7vh,16px);width:64%;max-width:9px;min-width:2px;background:var(--ink);transition:background .35s}
.marks i.later{background:transparent;box-shadow:inset 0 0 0 1.5px var(--ink)}
.marks b.at{position:relative}
.marks b.at::after{content:"";position:absolute;left:50%;bottom:-4px;top:0;width:1px;background:var(--ink);opacity:.35}
.picture:has(#who-CA:checked) i:not(.CA),.picture:has(#who-US:checked) i:not(.US),.picture:has(#who-UK:checked) i:not(.UK),.picture:has(#who-EU:checked) i:not(.EU){background:var(--hairline);box-shadow:none}
.rail{position:absolute;left:0;right:calc(var(--end) - 2px);bottom:calc(36px - var(--mark)/24);height:calc(var(--mark)/12);background:var(--red)}
.moves .rail{display:none}
.home{position:absolute;right:var(--side);bottom:calc(36px - var(--mark)/2);height:var(--mark);width:auto}
.months{position:absolute;left:0;right:calc(var(--end) + 12px);bottom:-4px;height:24px;color:var(--muted);font-size:14px;line-height:24px}
.months span{position:absolute}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;max-width:42rem;font-feature-settings:"tnum"}
th,td{font-weight:400;text-align:right;padding:7px 0 7px 20px}
thead th{color:var(--muted)}
th:first-child{text-align:left;padding-left:0}

.more{padding-top:clamp(96px,16vh,200px)}
.row{border-top:1px solid var(--hairline)}
.row>summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:32px;padding:clamp(18px,1.5vw,24px) 0;font-family:var(--display);font-weight:500;font-size:clamp(20px,1.75vw,28px);letter-spacing:-.03em;line-height:1.2;transition:color .4s}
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
@media (min-width:1181px) and (min-height:780px){:root{--mark:96px}}
@media (min-width:641px) and (max-height:760px){.beat .lede{max-width:54em;font-size:16px}.pic{--tall:19vh}.pic .field{--tall:19vh}}
@media (max-width:640px){
  :root{--mark:48px}
  .marks{grid-template-columns:repeat(var(--phone-days),minmax(0,1fr))}
  .marks .wide,.months,.pic .foot,.lede span,.picture figcaption span,h1 br{display:none}
  .pic{padding-top:76px;padding-bottom:20px}
  .who{font-size:min(14px,3.6vw);gap:4px min(14px,3vw)}
  .say{font-size:min(6.9vw,40px)}
  .beat .motto{font-size:min(4.1vw,20px)}
  .field{--tall:clamp(92px,20svh,240px);height:calc(var(--mark)/2 + var(--tall) + 40px)}
  h1{text-wrap:balance}
  .top nav a:not(:last-child){display:none}
  .beat .act{font-size:16px}
}

@media (prefers-reduced-motion:no-preference){
  html:not(.play) .say span{opacity:0}
  .play .say span{animation:arrive 1s calc(.1s + var(--i)*.11s) var(--slow) backwards}
  @keyframes arrive{from{opacity:0;filter:blur(14px);transform:translateY(.16em)}}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after,*::details-content{transition:none!important}}

.moves .film{height:calc(100svh + var(--beats)*62svh)}
.moves .screen{position:sticky;top:0;height:100svh;overflow:clip}
.moves .beat{position:absolute;inset:0;min-height:0;pointer-events:none}
.moves .beat.on{pointer-events:auto}
.moves .beat span,.moves .beat p{opacity:0;filter:blur(18px);transform:translateY(.1em) scale(1.03);transform-origin:0 60%;transition:opacity .45s,filter .45s,transform .6s}
.moves .beat.past span,.moves .beat.past p{transform:translateY(-.08em)}
.moves .beat.on span,.moves .beat.on p{opacity:1;filter:none;transform:none;transition:opacity 1.3s var(--d) var(--slow),filter 1.3s var(--d) var(--slow),transform 1.7s var(--d) var(--slow)}
.moves .top{opacity:0;transition:opacity 1.2s .5s}
.moves.landed .top{opacity:1}
.moves .pic .lede span,.moves .pic figcaption span,.moves .pic .who span,.moves .pic .months span,.moves .pic .foot span{opacity:1;filter:none;transform:none;transition:color .3s}
.moves .pic h1 span{--d:calc(.15s + var(--i)*.06s)}
.moves .beat .motto{--d:.4s}
.moves .beat .lede{--d:.5s}
.moves .beat .act{--d:.7s}
.moves .pic .picture-head,.moves .pic .foot,.moves .pic .months,.moves .pic .home{opacity:0;transition:opacity .4s}
.moves .pic .marks i{opacity:0;transform:translateY(-44px);transition:background .35s,opacity .35s,transform .01s .4s}
.moves .pic.on .marks i{opacity:1;transform:none;transition:background .35s,opacity .5s calc(.3s + var(--i)*8.5ms),transform .8s calc(.3s + var(--i)*8.5ms) var(--slow)}
.moves .pic.on .picture-head{opacity:1;transition:opacity 1.2s .9s}
.moves .pic.on .foot,.moves .pic.on .months{opacity:1;transition:opacity 1.2s 1.3s}
.moves .pic.on .home{opacity:1;transition:opacity 1s 1.3s}
.beat span{--d:calc(.3s + var(--i)*.2s)}
.beat p{--d:.95s}
`;
