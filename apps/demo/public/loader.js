// Page loader, in the brand's gold on black (dark theme) or on white (light theme). It is drawn with two
// pseudo-elements of <html>, so React hydration never sees extra nodes. The same file is copied into the
// chain demos (apps/demo/public/loader.js), so the logo is inline and it depends on nothing else.
(()=>{try{
const r=document.documentElement;
const MIN=550; // long enough to be seen on a fast page
const logo="url(\"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><linearGradient id="g" x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#F5D57A"/><stop offset=".5" stop-color="#D4AF37"/><stop offset="1" stop-color="#8B6F2E"/></linearGradient><path d="M25,85 L25,15 L75,85 L75,15" fill="none" stroke="url(#g)" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/><circle cx="25" cy="15" r="7" fill="#0A0A0C"/><circle cx="50" cy="50" r="7" fill="#0A0A0C"/><circle cx="75" cy="85" r="7" fill="#0A0A0C"/></svg>')+"\")";
const css=`
html[data-ldr]{--ld-bg:#FFF;--ld-glow:#D4AF3726;--ld-track:#D4AF3733;--ld-a:#8B6F2E;--ld-b:#D4AF37}
html[data-ldr][data-ldr-t=dark]{--ld-bg:#000;--ld-glow:#D4AF3733;--ld-track:#D4AF3726;--ld-a:#D4AF37;--ld-b:#F5D57A}
html[data-ldr]::before,html[data-ldr]::after{content:"";position:fixed;z-index:2147483000;transition:opacity .35s ease}
html[data-ldr]::before{inset:0;background:${logo} center/70px 70px no-repeat,radial-gradient(circle at center,var(--ld-glow),#0000 190px),var(--ld-bg);animation:ld-pulse 1.1s ease-in-out infinite}
html[data-ldr]::after{left:50%;top:50%;width:156px;height:156px;margin:-78px 0 0 -78px;border-radius:50%;pointer-events:none;background:conic-gradient(var(--ld-track),var(--ld-a) 200deg,var(--ld-b) 300deg,var(--ld-track) 301deg);-webkit-mask:radial-gradient(farthest-side,#0000 calc(100% - 8px),#000 calc(100% - 7px));mask:radial-gradient(farthest-side,#0000 calc(100% - 8px),#000 calc(100% - 7px));animation:ld-spin .9s cubic-bezier(.6,.2,.4,.8) infinite}
html[data-ldr=nav]::before{animation:ld-in .15s both,ld-pulse 1.1s ease-in-out infinite}
html[data-ldr=nav]::after{animation:ld-in .15s both,ld-spin .9s cubic-bezier(.6,.2,.4,.8) infinite}
html[data-ldr=out]::before,html[data-ldr=out]::after{animation:none;opacity:0;pointer-events:none}
@keyframes ld-in{from{opacity:0}}
@keyframes ld-spin{to{rotate:360deg}}
@keyframes ld-pulse{50%{background-size:84px 84px,auto,auto}}
@media (prefers-reduced-motion:reduce){html[data-ldr]::before,html[data-ldr]::after{animation:none}}
@media print{html[data-ldr]::before,html[data-ldr]::after{display:none}}`;
const style=document.createElement('style');style.textContent=css;(document.head||r).appendChild(style);
// The choice saved by the visitor wins: in React pages this runs before the script that sets data-theme.
const theme=()=>{let t;try{t=localStorage.getItem('nirium_theme')||localStorage.getItem('nirium-demo-theme')}catch(e){}return(new URLSearchParams(location.search).get('t')||t||r.dataset.theme)==='dark'?'dark':'light'};
let since=0,off=0,safety=0,later=0,watch=0;
const stop=()=>{clearTimeout(off);clearTimeout(safety);clearTimeout(later);clearInterval(watch)};
const out=()=>{stop();if(!r.hasAttribute('data-ldr'))return;r.setAttribute('data-ldr','out');off=setTimeout(()=>{r.removeAttribute('data-ldr');r.removeAttribute('data-ldr-t')},380)};
const hide=()=>{clearInterval(watch);clearTimeout(later);later=setTimeout(out,Math.max(0,MIN-(Date.now()-since)))};
const show=mode=>{stop();since=Date.now();r.setAttribute('data-ldr-t',theme());r.setAttribute('data-ldr',mode);safety=setTimeout(out,8000)};
if(document.readyState==='loading'){show('in');addEventListener('DOMContentLoaded',hide,{once:true})}
addEventListener('pageshow',e=>{if(e.persisted)out()});
// Going to another page of the site. A full load keeps it until the new page takes over; an in-app
// navigation hides it once the address has changed.
const go=url=>{
 const u=new URL(url,location.href),from=location.pathname;
 if(u.origin!==location.origin||u.pathname===from||/\.[a-z0-9]{1,5}$/i.test(u.pathname))return;
 show('nav');watch=setInterval(()=>{if(location.pathname!==from)hide()},80);
};
addEventListener('click',e=>{
 if(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
 const a=e.target.closest&&e.target.closest('a[href]');
 if(a&&!(a.target&&a.target!=='_self')&&!a.hasAttribute('download'))go(a.href);
},true);
// Forms that really leave the page (the home checker goes to /verify).
addEventListener('submit',e=>{const f=e.target;if(!e.defaultPrevented&&f.method!=='dialog'&&!(f.target&&f.target!=='_self'))go(f.action)});
}catch(e){}})();
