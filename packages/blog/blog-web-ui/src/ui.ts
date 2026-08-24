/**
 * go_blog 的共享视觉语言。
 *
 * 这里不是重新设计，而是把参考工程分散在 theme/base、classic、public、
 * get_public、link 等样式中的稳定视觉规则收拢成 Cordis Web 插件可直接内联
 * 的资源。页面结构继续由服务端渲染，主题选择和编辑器交互在浏览器执行。
 */
export const uiStyles = String.raw`
:root {
  color-scheme: light;
  --ui-canvas:#f4f1e8;--ui-surface:#fffdf7;--ui-surface-raised:#e8e0d0;
  --ui-text:#25211d;--ui-text-soft:#564f47;--ui-text-muted:#756c62;
  --ui-line:#25211d;--ui-line-soft:rgba(37,33,29,.23);
  --ui-cream:#fffdf7;--ui-amber:#b38a48;--ui-amber-soft:#eadbbd;
  --ui-coral:#c84f35;--ui-coral-soft:#efd2c8;--ui-sky:#566f76;
  --ui-sky-soft:#cbd9d9;--ui-rose:#9b6678;--ui-rose-soft:#e5d3d9;
  --ui-success:#697873;--ui-warning:#a97024;--ui-danger:#b54335;
  --ui-shadow:#61584f;--ui-shadow-soft:rgba(37,33,29,.12);--ui-dot:rgba(37,33,29,.055);
  --ui-font-display:"STKaiti","KaiTi","Songti SC",Georgia,serif;
  --ui-font-body:Georgia,"Noto Serif SC","Songti SC",serif;
  --ui-font-sans:Georgia,"Noto Serif SC","Songti SC",serif;
  --ui-font-mono:"Cascadia Mono",Consolas,"SFMono-Regular",monospace;
  --ui-radius:3px;--ui-radius-sm:2px;
}
:root[data-theme="terminal"] {
  color-scheme:dark;--ui-canvas:#14100c;--ui-surface:#211a14;--ui-surface-raised:#30271e;
  --ui-text:#f3e7d1;--ui-text-soft:#c9bba6;--ui-text-muted:#9f907d;--ui-line:#eadfcd;
  --ui-line-soft:#554a3e;--ui-cream:#fff1d6;--ui-amber:#e1a82f;--ui-amber-soft:#5b431d;
  --ui-coral:#f15a29;--ui-coral-soft:#55271b;--ui-sky:#62acd0;--ui-sky-soft:#203d4b;
  --ui-rose:#d37aa2;--ui-rose-soft:#4b293a;--ui-success:#75b596;--ui-warning:#e2ad4e;
  --ui-danger:#f07868;--ui-shadow:#050403;--ui-shadow-soft:rgba(0,0,0,.34);
  --ui-dot:rgba(243,231,209,.08);--ui-font-display:"Arial Rounded MT Bold","Trebuchet MS","PingFang SC",sans-serif;
}
:root[data-theme="watercolor"] {
  --ui-canvas:#fbf7ec;--ui-surface:#fffdf6;--ui-surface-raised:#f1e7cd;--ui-text:#3b3028;
  --ui-text-soft:#6f5c4c;--ui-text-muted:#8b7867;--ui-line:#3b3028;
  --ui-line-soft:rgba(59,48,40,.28);--ui-amber:#d79a2b;--ui-amber-soft:#f3ddb0;
  --ui-coral:#dc5a3c;--ui-coral-soft:#f3c7b7;--ui-sky:#4056b5;--ui-sky-soft:#bfd8e8;
  --ui-rose:#c8738f;--ui-rose-soft:#eed3dc;--ui-success:#688960;--ui-warning:#b97d21;
  --ui-danger:#bd4938;--ui-shadow:#695749;--ui-shadow-soft:rgba(76,57,42,.13);
  --ui-dot:rgba(64,86,181,.08);--ui-font-display:"Segoe Print","STKaiti","KaiTi",cursive;
  --ui-radius:13px;--ui-radius-sm:8px;
}
:root[data-theme="atlas-celadon"] {
  --ui-canvas:#e7efea;--ui-surface:#edf4f0;--ui-surface-raised:#b8d2c7;--ui-text:#283c39;
  --ui-text-soft:#425c56;--ui-text-muted:#617a74;--ui-line:#283c39;--ui-line-soft:rgba(40,60,57,.26);
  --ui-coral:#3f6f66;--ui-coral-soft:#b8d2c7;--ui-amber:#7fa99a;--ui-shadow:#283c39;
  --ui-shadow-soft:rgba(63,111,102,.16);--ui-font-display:"Noto Serif SC","Songti SC","STSong",serif;
}
:root[data-theme="atlas-dunhuang"] {
  color-scheme:dark;--ui-canvas:#2b2533;--ui-surface:#352d3e;--ui-surface-raised:#66506b;
  --ui-text:#e7d2a1;--ui-text-soft:#cbb989;--ui-text-muted:#9f8f70;--ui-line:#e7d2a1;
  --ui-line-soft:rgba(231,210,161,.25);--ui-coral:#d9a441;--ui-coral-soft:#66506b;
  --ui-amber:#b56a4c;--ui-shadow:#100d13;--ui-shadow-soft:rgba(0,0,0,.38);
  --ui-font-display:"Noto Serif SC","Songti SC","STSong",serif;
}
*{box-sizing:border-box}
html{min-height:100%;background:var(--ui-canvas)}
body{min-height:100vh;margin:0;color:var(--ui-text);background:var(--ui-canvas);font:15px/1.6 var(--ui-font-body)}
body::before{position:fixed;inset:0;z-index:-1;content:"";pointer-events:none;background-image:radial-gradient(circle,var(--ui-dot) 1px,transparent 1px);background-size:22px 22px;opacity:.32}
a{color:inherit;text-decoration:none}a:hover{color:var(--ui-coral)}
button,input,textarea,select{font:inherit}button{color:inherit}
input,textarea,select{border:1px solid var(--ui-line-soft);border-radius:2px;background:var(--ui-surface);color:var(--ui-text)}
:focus-visible{outline:2px solid var(--ui-coral);outline-offset:3px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.site-shell{width:min(1180px,calc(100% - 48px));margin-inline:auto}
.site-hanging-nav{position:relative;display:flex;gap:18px;align-items:center;justify-content:space-between;min-height:72px;border-bottom:1px solid var(--ui-line-soft)}
.site-hanging-nav a{font:11px/1.2 var(--ui-font-mono);letter-spacing:.08em}
.site-page-hero{position:relative;display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,280px);gap:clamp(28px,6vw,90px);align-items:center;min-height:320px;padding:76px 0 54px;border-bottom:1px solid var(--ui-line-soft)}
.site-page-hero::before{position:absolute;left:0;right:0;top:24px;height:1px;content:"";background:color-mix(in srgb,var(--ui-coral) 68%,transparent)}
.site-page-hero__copy{max-width:760px}.site-kicker{margin:0 0 12px;color:var(--ui-amber);font:10px/1.4 var(--ui-font-mono);letter-spacing:.15em;text-transform:uppercase}
.site-page-title{margin:0;color:var(--ui-text);font:700 clamp(42px,7vw,84px)/.98 var(--ui-font-display);letter-spacing:-.045em;text-wrap:balance}
.site-page-description{max-width:650px;margin:22px 0 0;color:var(--ui-text-soft);font:16px/1.85 var(--ui-font-body)}
.site-page-hero__exhibit{position:relative;display:grid;place-items:center;min-height:250px}
.site-page-hero__exhibit::before{position:absolute;left:50%;bottom:calc(50% + 86px);width:1px;height:120px;content:"";background:color-mix(in srgb,var(--ui-coral) 72%,transparent)}
.site-page-hero__exhibit::after{position:absolute;left:calc(50% - 4px);top:23px;width:7px;height:7px;content:"";border:1px solid var(--ui-coral);border-radius:50%;background:var(--ui-canvas)}
.site-section{position:relative;padding:52px 0;border-bottom:1px solid var(--ui-line-soft)}
.site-section-heading{display:flex;gap:24px;align-items:end;justify-content:space-between;margin-bottom:28px}.site-section-heading h2{margin:0;font:700 clamp(26px,4vw,42px)/1.1 var(--ui-font-display)}
.site-section-heading p{max-width:520px;margin:0;color:var(--ui-text-muted);line-height:1.65}
.site-paper-panel{color:var(--ui-text);border:1px solid var(--ui-line-soft);background:color-mix(in srgb,var(--ui-surface) 92%,transparent);box-shadow:5px 6px 0 var(--ui-shadow-soft)}
.site-ticket{display:inline-flex;gap:8px;align-items:center;justify-content:center;min-height:40px;padding:8px 16px;color:var(--ui-text);border:1px solid var(--ui-line);border-radius:2px;background:var(--ui-surface);box-shadow:3px 3px 0 var(--ui-shadow-soft);cursor:pointer;font:600 13px/1 var(--ui-font-sans);transition:.18s ease}
.site-ticket:hover,.site-ticket:focus-visible{color:var(--ui-canvas);background:var(--ui-coral);transform:translate(-1px,-2px)}
.site-status-mark{display:inline-flex;align-items:center;min-height:24px;padding:3px 9px;color:var(--ui-coral);border:1px solid currentColor;font:9px/1 var(--ui-font-mono);letter-spacing:.08em;text-transform:uppercase;transform:rotate(-1deg)}
.site-empty-state{display:grid;justify-items:center;max-width:560px;margin:40px auto;padding:46px 24px;color:var(--ui-text-soft);border-top:1px solid var(--ui-line-soft);border-bottom:1px solid var(--ui-line-soft);text-align:center}
.site-empty-state .site-symbol{--symbol-size:150px;margin-bottom:14px}.site-empty-state h2,.site-empty-state h3{margin:0 0 10px;color:var(--ui-text)}
.site-index-list{margin:0;padding:8px 24px}.site-index-list>a,.site-index-list>p{position:relative;display:flex;min-height:64px;margin:0;padding:18px 18px 18px 36px;align-items:center;justify-content:space-between;gap:20px;color:var(--ui-text-soft);border-bottom:1px solid var(--ui-line-soft);line-height:1.65}.site-index-list>a:last-child,.site-index-list>p:last-child{border-bottom:0}.site-index-list>a::before,.site-index-list>p::before{position:absolute;left:8px;top:27px;width:9px;height:9px;content:"";border:1px solid var(--ui-coral);transform:rotate(45deg)}.site-index-list strong{color:var(--ui-text)}.site-index-list small{color:var(--ui-text-muted);font:10px/1.4 var(--ui-font-mono)}
.site-symbol,.site-page-symbol{--symbol-sheet:none;--symbol-x:0%;--symbol-y:0%;display:block;width:var(--symbol-size,180px);aspect-ratio:1;flex:0 0 auto;background-image:var(--symbol-sheet);background-repeat:no-repeat;background-position:var(--symbol-x) var(--symbol-y);background-size:500% 200%;filter:var(--ui-symbol-filter,saturate(.78) contrast(1.02) drop-shadow(0 12px 10px rgba(37,33,29,.11)))}
[data-symbol="portal"]{--symbol-sheet:url("/assets/visual-symbols-05.webp");--symbol-x:50%;--symbol-y:100%}
[data-symbol="archive"]{--symbol-sheet:url("/assets/visual-symbols-06.webp");--symbol-x:75%;--symbol-y:0%}
[data-symbol="article"]{--symbol-sheet:url("/assets/visual-symbols-06.webp");--symbol-x:25%;--symbol-y:100%}
[data-symbol="search"]{--symbol-sheet:url("/assets/visual-symbols-06.webp");--symbol-x:50%;--symbol-y:0%}
[data-symbol="editor"]{--symbol-sheet:url("/assets/visual-symbols-06.webp");--symbol-x:0%;--symbol-y:0%}
[data-symbol="account"]{--symbol-sheet:url("/assets/visual-symbols-09.webp");--symbol-x:75%;--symbol-y:0%}
[data-symbol="empty"]{--symbol-sheet:url("/assets/visual-symbols-10.webp");--symbol-x:100%;--symbol-y:100%}

/* 与 go_blog 一致的主题浮签。 */
.ui-theme-picker{position:fixed;top:max(16px,env(safe-area-inset-top));right:max(18px,env(safe-area-inset-right));z-index:10000;color:var(--ui-text);font-family:var(--ui-font-sans)}
.ui-theme-picker__trigger{display:inline-flex;min-width:92px;min-height:42px;align-items:center;justify-content:center;gap:7px;padding:7px 13px;border:2px solid var(--ui-line);border-radius:999px;background:var(--ui-surface);color:var(--ui-text);box-shadow:3px 3px 0 var(--ui-shadow);cursor:pointer;transition:.16s ease}
.ui-theme-picker__trigger:hover{transform:translate(-1px,-1px);box-shadow:4px 4px 0 var(--ui-shadow)}.ui-theme-picker__trigger-mark{font-size:19px;line-height:1}
.ui-theme-picker__panel{position:absolute;top:calc(100% + 10px);right:0;width:min(310px,calc(100vw - 28px));padding:14px;border:2px solid var(--ui-line);border-radius:17px;background:var(--ui-surface);box-shadow:5px 5px 0 var(--ui-shadow)}
.ui-theme-picker__panel[hidden]{display:none}.ui-theme-picker__title{margin:0 0 10px;color:var(--ui-text-soft);font:11px/1 var(--ui-font-mono);letter-spacing:.12em;text-transform:uppercase}
.ui-theme-picker__options{display:grid;max-height:min(430px,62vh);gap:9px;overflow-y:auto}.ui-theme-picker__option{display:grid;grid-template-columns:82px minmax(0,1fr);gap:11px;width:100%;padding:9px;align-items:center;border:1px solid var(--ui-line-soft);border-radius:12px;background:transparent;color:var(--ui-text);text-align:left;cursor:pointer}
.ui-theme-picker__option:hover,.ui-theme-picker__option.is-selected{border-color:var(--ui-coral);background:color-mix(in srgb,var(--ui-coral-soft) 58%,var(--ui-surface))}.ui-theme-picker__option strong,.ui-theme-picker__option small{display:block}.ui-theme-picker__option strong{margin-bottom:3px;font-size:13px}.ui-theme-picker__option small{color:var(--ui-text-muted);font-size:10px}
.ui-theme-picker__preview{display:flex;height:48px;padding:8px;align-items:flex-end;gap:5px;border:1px solid currentColor;overflow:hidden}.ui-theme-picker__preview i{display:block;border:1px solid currentColor}.ui-theme-picker__preview i:nth-child(1){width:33%;height:70%}.ui-theme-picker__preview i:nth-child(2){width:42%;height:100%}.ui-theme-picker__preview i:nth-child(3){width:25%;height:52%}

/* 公开阅览室。 */
.top-nav{height:73px;border-bottom:1px solid var(--ui-line-soft);background:color-mix(in srgb,var(--ui-canvas) 92%,transparent)}
.top-nav-inner{max-width:none;min-height:72px;padding:0}.nav-brand{display:flex;align-items:center;gap:10px}.brand-icon{display:grid;place-items:center;width:36px;height:36px;color:var(--ui-canvas);border:1px solid var(--ui-line);border-radius:50%;background:var(--ui-coral);box-shadow:2px 2px 0 var(--ui-shadow-soft);font:700 18px/1 var(--ui-font-display);transform:rotate(-3deg)}
.brand-text{color:var(--ui-text);font:700 16px/1 var(--ui-font-display);letter-spacing:.04em}.nav-search{position:absolute;left:50%;display:flex;width:400px;max-width:42vw;height:36px;align-items:center;gap:10px;padding:0 12px;color:var(--ui-text-muted);border:1px solid var(--ui-line-soft);border-radius:2px;background:var(--ui-surface);transform:translateX(-50%)}
.nav-search:focus-within{border-color:var(--ui-coral);box-shadow:0 0 0 3px var(--ui-coral-soft)}.nav-search-input{width:100%;padding:0;border:0;outline:0;background:transparent;color:var(--ui-text)}.search-glyph{font:15px/1 var(--ui-font-mono)}
.nav-actions{display:flex}.btn-icon{display:grid;width:38px;height:38px;place-items:center;color:var(--ui-coral);border:1px solid var(--ui-line-soft);border-radius:0;background:var(--ui-surface);cursor:pointer;font-size:16px}
.public-hero{display:grid;margin:0 auto;color:var(--ui-text);background:transparent}.public-hero .hero-content{max-width:none;margin:0 auto;padding:0;text-align:left}.public-hero .site-page-title{margin-bottom:8px;font-size:clamp(48px,7vw,84px);letter-spacing:-.5px}.public-hero .site-page-description{margin-bottom:24px;font-size:15px;line-height:1.85}.hero-stats{display:inline-flex;align-items:center;justify-content:flex-start;margin-top:24px;border:1px solid var(--ui-line-soft);box-shadow:2px 2px 0 var(--ui-shadow-soft)}.hero-stat{display:flex;flex-direction:column;align-items:center;padding:7px 12px;color:var(--ui-coral);border:1px solid currentColor;border-radius:2px}.hero-stat-value{font:700 24px/1.6 var(--ui-font-sans)}.hero-stat-label{margin-top:2px;font-size:11.7px;line-height:1.6}
.blog-main{max-width:none;margin:0 auto;padding:54px 0 80px}.blog-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}.blog-grid.list-view{grid-template-columns:1fr;max-width:750px;margin-inline:auto}.blog-card{min-width:0;color:var(--ui-text);border:1px solid var(--ui-line-soft);border-radius:0;background:var(--ui-surface);box-shadow:4px 5px 0 var(--ui-shadow-soft);transition:.18s ease}.blog-card:hover{border-color:var(--ui-coral);box-shadow:6px 7px 0 var(--ui-shadow-soft);transform:translateY(-3px)}
.blog-card-inner{display:flex;align-items:center;gap:14px;padding:18px 20px}.blog-card-link{display:flex;min-height:86px;align-items:center;justify-content:space-between;padding:20px 18px 18px 16px}.blog-card-content{flex:1;min-width:0}.blog-card-body{min-width:0}.blog-card-title{display:-webkit-box;margin:0 0 10px;color:var(--ui-text);overflow:hidden;font:600 15px/1.4 var(--ui-font-body);overflow-wrap:anywhere;-webkit-box-orient:vertical;-webkit-line-clamp:2}.blog-card-footer{display:flex;gap:10px;align-items:center;margin:0}.blog-card-meta{display:flex;gap:9px;align-items:center;margin-top:12px}.blog-date{color:var(--ui-text-muted);font:11.25px/1.6 var(--ui-font-mono)}.blog-card-arrow{flex-shrink:0;color:var(--ui-coral);font:13px/1 var(--ui-font-mono);opacity:0;transform:translateX(-4px);transition:.2s ease}.blog-card:hover .blog-card-arrow{opacity:1;transform:translateX(0)}
.blog-card-preview{display:-webkit-box;margin:10px 0 0;overflow:hidden;color:var(--ui-text-muted);font-size:13px;-webkit-box-orient:vertical;-webkit-line-clamp:2}.page-footer{padding:0;color:var(--ui-text-muted);border-top:1px solid var(--ui-line-soft);background:transparent;font-family:var(--ui-font-mono)}.footer-inner{display:flex;max-width:1100px;margin:0 auto;padding:16px 24px;gap:8px;align-items:center;justify-content:center;font-size:12px}

/* 私人博客档案和工作台。 */
.library-header .library-brand,.main-header .brand{display:flex;gap:9px;align-items:center}.library-brand span,.main-header .brand span,.query-brand span{display:grid;width:34px;height:34px;place-items:center;color:var(--ui-canvas);border:1px solid var(--ui-line);border-radius:50%;background:var(--ui-coral);font:700 17px/1 var(--ui-font-display)}
.library-header nav,.main-header nav{display:flex;gap:22px;align-items:center}.library-write{color:var(--ui-coral)!important}.library-toolbar{display:flex;gap:14px;align-items:center;margin-top:36px;padding:14px}.search-wrapper{display:flex;flex:1;align-items:center;gap:10px}.search-wrapper input{width:100%;padding:10px 4px;border:0;background:transparent;outline:0}.search-wrapper select{padding:8px}.library-count{position:absolute;bottom:18px;padding:5px 10px;color:var(--ui-coral);border:1px solid currentColor;font:10px/1 var(--ui-font-mono)}
.filter-tags{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 26px}.filter-tags a{padding:6px 10px;border:1px solid var(--ui-line-soft);font:10px/1 var(--ui-font-mono)}.filter-tags a.is-active{color:var(--ui-canvas);border-color:var(--ui-coral);background:var(--ui-coral)}.pagination{display:flex;gap:18px;align-items:center;justify-content:center;margin:40px 0;color:var(--ui-text-muted);font:11px/1.4 var(--ui-font-mono)}
.back-link{display:inline-block;margin-bottom:18px;color:var(--ui-coral);font:10px/1.4 var(--ui-font-mono);letter-spacing:.08em}.standalone-query{display:flex;gap:12px;padding:14px}.standalone-query input{flex:1;min-width:0;padding:10px 12px;border:0;background:transparent;outline:0}.query-status{margin:22px 0;color:var(--ui-text-muted);font:10px/1.5 var(--ui-font-mono)}.search-results{display:grid;gap:14px}.search-result{display:flex;min-height:82px;padding:17px 20px;align-items:center;justify-content:space-between}.search-result span{display:grid;gap:7px}.search-result small{color:var(--ui-text-muted);font:9px/1.4 var(--ui-font-mono)}.search-result strong{font-size:17px}.search-result i{color:var(--ui-coral);font-style:normal}
.editor-drawer{margin:52px 0}.editor-drawer>summary{cursor:pointer;list-style:none}.editor-drawer>summary::-webkit-details-marker{display:none}.editor-page{padding-bottom:70px}.editor-panel{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px;margin-top:26px}.editor-form,.editor-preview{min-width:0;padding:24px}.editor-form label{display:block;margin:0 0 16px;color:var(--ui-text-soft);font:11px/1.4 var(--ui-font-mono);letter-spacing:.06em}.editor-form input,.editor-form select,.editor-form textarea{width:100%;margin-top:7px;padding:11px}.editor-form textarea{min-height:430px;resize:vertical;font:14px/1.7 var(--ui-font-mono)}.editor-actions,.danger-row{display:flex;gap:12px;align-items:center;justify-content:space-between}.upload{cursor:pointer}.upload input{display:none}.preview{min-height:430px}.danger{color:var(--ui-danger);border-color:currentColor}.meta-row{color:var(--ui-text-muted);font:10px/1.7 var(--ui-font-mono)}

/* 公开/分享阅读器。 */
.reader-body{display:flex;overflow-x:hidden;font-size:16px;line-height:1.6}.sidebar-container{position:fixed;top:22px;left:24px;z-index:100;width:254px;height:calc(100vh - 44px);color:var(--ui-text);border:1px solid var(--ui-line-soft);border-radius:2px;background:color-mix(in srgb,var(--ui-surface) 94%,transparent);box-shadow:6px 7px 0 var(--ui-shadow-soft);transition:transform .3s ease}.sidebar-container.hide-sidebar{transform:translateX(-280px)}
.sidebar{display:flex;width:100%;height:100%;padding:20px;overflow-y:auto;flex-direction:column}.sidebar>a{text-align:center;font-weight:700}.sidebar .img-cycle{display:grid;width:34px;height:34px;margin-inline:auto;place-items:center;color:var(--ui-canvas);border:1px solid var(--ui-line);border-radius:50%;background:var(--ui-coral);box-shadow:2px 2px 0 var(--ui-shadow-soft);font:700 18px/1 var(--ui-font-display)}
.reader-artifact{position:relative;display:grid;justify-items:center;margin:6px 0 18px;padding-top:28px}.reader-artifact::before{position:absolute;top:0;left:50%;width:1px;height:42px;content:"";background:var(--ui-coral)}.reader-artifact .site-symbol{--symbol-size:92px}.reader-artifact .site-status-mark{margin-top:-5px;background:var(--ui-surface)}
.sidebar h2{margin:0;text-align:center;font:700 22px/1.25 var(--ui-font-display);overflow-wrap:anywhere}.sidebar p,.sidebar label{color:var(--ui-text-muted)}.sidebar input{width:100%;padding:8px}.separator{height:1px;margin:15px 0;background:var(--ui-line-soft)}.bubble{position:absolute;top:50%;right:-15px;display:flex;width:30px;height:40px;align-items:center;justify-content:center;color:var(--ui-canvas);border:1px solid var(--ui-line);border-radius:0 2px 2px 0;background:var(--ui-coral);cursor:pointer;transform:translateY(-50%)}
.reader-workspace{flex:1;min-height:100vh;margin-left:330px;padding:22px 28px 50px;transition:margin-left .3s ease}.reader-paper{min-height:calc(100vh - 44px);margin-bottom:20px;overflow:hidden;border:1px solid var(--ui-line-soft);border-radius:2px;background:var(--ui-surface);box-shadow:7px 8px 0 var(--ui-shadow-soft)}.reader-paper .markdown{max-width:880px;margin-inline:auto;padding:clamp(28px,6vw,72px);color:var(--ui-text);background:transparent;font-size:16px;line-height:1.9}
.markdown h1,.markdown h2,.markdown h3,.markdown h4{margin-top:1.5em;margin-bottom:.55em;padding-bottom:5px;color:var(--ui-text);border-bottom:1px solid var(--ui-line-soft);font-family:var(--ui-font-display)}.markdown h1:first-child{margin-top:0}.markdown p{margin:0 0 1em}.markdown a{color:var(--ui-coral)}.markdown blockquote{margin-left:0;padding:10px 14px;color:var(--ui-text-soft);border-left:4px solid var(--ui-coral);background:var(--ui-surface-raised)}.markdown pre{padding:1em;overflow-x:auto;color:var(--ui-canvas);border:1px solid var(--ui-line-soft);border-radius:2px;background:var(--ui-text)}.markdown code{font-family:var(--ui-font-mono)}.markdown :not(pre)>code{padding:2px 5px;background:var(--ui-surface-raised)}.markdown img{max-width:100%;height:auto}.markdown table{width:100%;border-collapse:collapse}.markdown th,.markdown td{padding:8px 12px;border:1px solid var(--ui-line-soft)}
.reader-controls{max-width:880px;margin:28px auto;padding:24px}.reader-controls summary{cursor:pointer;font-weight:700}.back-ticket{margin-top:auto}

/* 主页入口。 */
.query-form{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;margin-top:30px;padding:12px}.query-form input{min-width:0;padding:10px 12px;border:0;background:transparent;outline:0}.query-actions{display:flex;gap:10px}.quick-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.quick-item{display:grid;min-height:128px;padding:20px;border:1px solid var(--ui-line-soft);background:var(--ui-surface);box-shadow:4px 5px 0 var(--ui-shadow-soft);transition:.18s ease}.quick-item:hover{color:var(--ui-text);border-color:var(--ui-coral);transform:translateY(-3px)}.quick-item>span{color:var(--ui-coral);font:24px/1 var(--ui-font-display)}.quick-item strong{align-self:end;font:700 21px/1.2 var(--ui-font-display)}.quick-item small{color:var(--ui-text-muted)}.recent-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.recent-card{display:grid;padding:18px;border:1px solid var(--ui-line-soft);background:var(--ui-surface);box-shadow:4px 5px 0 var(--ui-shadow-soft)}.recent-card time{color:var(--ui-text-muted);font:9px/1.5 var(--ui-font-mono)}.recent-card strong{margin-top:8px}.recent-card p{margin:8px 0 0;color:var(--ui-text-muted);font-size:13px}

/* 登录、密码和分享票据。 */
.auth-page{display:grid;min-height:100vh;place-items:center;padding:36px}.login-container{position:relative;width:min(440px,calc(100vw - 32px));padding:38px 42px 42px}.login-artifact{display:grid;justify-items:center}.login-artifact .site-symbol{--symbol-size:112px}.login-title{margin:12px 0 28px;text-align:center;font:700 42px/1 var(--ui-font-display)}.login-tabs{display:flex;margin-bottom:24px;border-bottom:1px solid var(--ui-line-soft)}.tab-button{flex:1;padding:10px;border:0;border-bottom:2px solid transparent;background:transparent;cursor:pointer}.tab-button.active{color:var(--ui-coral);border-bottom-color:currentColor}.form-group{margin:0 0 18px}.form-group label{display:block;margin-bottom:7px;color:var(--ui-text-soft);font:10px/1.4 var(--ui-font-mono)}.form-group input{width:100%;padding:12px}.login-button{width:100%;min-height:46px;color:var(--ui-canvas);border:1px solid var(--ui-line);background:var(--ui-coral);box-shadow:3px 3px 0 var(--ui-shadow)}.narrow-card{width:min(560px,calc(100vw - 32px));padding:34px}.narrow-card h1{font:700 38px/1.15 var(--ui-font-display)}.share-url{width:100%;padding:12px;font-family:var(--ui-font-mono)}

:root[data-theme="terminal"] .site-paper-panel,:root[data-theme="terminal"] .blog-card,:root[data-theme="terminal"] .quick-item,:root[data-theme="terminal"] .reader-paper{box-shadow:6px 7px 0 var(--ui-shadow)}
:root[data-theme="watercolor"] .site-paper-panel,:root[data-theme="watercolor"] .blog-card,:root[data-theme="watercolor"] .quick-item,:root[data-theme="watercolor"] .reader-paper{border-radius:18px 13px 20px 14px;box-shadow:0 12px 28px var(--ui-shadow-soft)}

@media(max-width:900px){.blog-grid,.quick-grid,.recent-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.editor-panel{grid-template-columns:1fr}.nav-search{width:330px}.ui-theme-picker{top:auto;right:10px;bottom:12px}}
@media(max-width:768px){.site-shell{width:calc(100% - 28px)}.site-page-hero{grid-template-columns:1fr;min-height:0;padding:56px 0 42px}.site-page-hero__exhibit{grid-row:1;min-height:180px}.site-page-hero__exhibit::before{bottom:calc(50% + 62px);height:80px}.site-page-symbol{--symbol-size:150px}.site-page-title{font-size:clamp(40px,14vw,62px)}.reader-workspace{margin-left:0;padding:16px 14px 40px}.top-nav-inner{width:calc(100% - 28px)}.brand-text{display:none}.nav-search{position:static;max-width:none;flex:1;transform:none}.public-hero,.blog-main{width:calc(100% - 28px)}.blog-main{padding:42px 0 64px}}
@media(max-width:560px){.blog-grid,.quick-grid,.recent-grid{grid-template-columns:1fr}.top-nav-inner{gap:10px}.nav-actions{flex:0 0 auto}.public-hero .site-page-description{font-size:13.5px}.hero-stat-value{font-size:16.5px}.blog-card-inner{padding:14px 16px}.blog-card-title{font-size:13.5px}.site-section-heading{display:block}.site-section-heading p{margin-top:12px}.query-form{grid-template-columns:1fr}.query-actions{display:grid;grid-template-columns:1fr 1fr}.editor-form,.editor-preview{padding:18px}.footer-inner{white-space:nowrap;overflow:hidden}.login-container{padding:28px 24px}.pagination{flex-wrap:wrap}.ui-theme-picker__trigger{min-width:78px;min-height:38px;padding:6px 11px}.ui-theme-picker__panel{top:auto;bottom:calc(100% + 10px)}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;animation:none!important;transition:none!important}}
@media print{.ui-theme-picker,.sidebar-container,.reader-controls{display:none!important}.reader-workspace{margin:0;padding:0}.reader-paper{border:0;box-shadow:none}}
`

/** 主题选择、公开页过滤、阅读器侧栏和 Markdown 编辑器的浏览器行为。 */
export const uiScript = String.raw`
(function () {
  'use strict';
  var storageKey = 'guccang-theme';
  var root = document.documentElement;
  var themes = {
    classic:{name:'墨纸经典',shortName:'经典',colorScheme:'light',colors:['#F4F1E8','#C84F35','#566F76'],tagline:'清晰骨架 · 克制陈列'},
    terminal:{name:'夜间终端',shortName:'终端',colorScheme:'dark',colors:['#211A14','#F15A29','#E1A82F'],tagline:'硬边票据 · 点阵'},
    watercolor:{name:'水彩小馆',shortName:'水彩',colorScheme:'light',colors:['#FFFDF6','#DC5A3C','#4056B5'],tagline:'纸张晕染 · 手绘'},
    'atlas-celadon':{name:'青瓷雨',shortName:'青瓷',colorScheme:'light',colors:['#E7EFEA','#7FA99A','#3F6F66'],tagline:'雨水洗过青瓷釉面'},
    'atlas-dunhuang':{name:'敦煌暮色',shortName:'敦煌',colorScheme:'dark',colors:['#2B2533','#B56A4C','#D9A441'],tagline:'矿物金穿过风沙与飘带'}
  };
  function savedTheme(){try{var value=localStorage.getItem(storageKey);return themes[value] ? value : 'classic';}catch(_error){return 'classic';}}
  function applyTheme(theme,persist){theme=themes[theme]?theme:'classic';root.dataset.theme=theme;root.style.colorScheme=themes[theme].colorScheme;if(persist){try{localStorage.setItem(storageKey,theme);}catch(_error){}}updatePicker(theme);}
  function updatePicker(theme){var trigger=document.querySelector('[data-theme-picker-trigger]');if(trigger){trigger.setAttribute('aria-label','选择网站主题，当前：'+themes[theme].name);trigger.title='当前主题：'+themes[theme].name;var label=trigger.querySelector('[data-theme-picker-label]');if(label)label.textContent=themes[theme].shortName;}document.querySelectorAll('[data-theme-option]').forEach(function(option){var selected=option.dataset.themeOption===theme;option.setAttribute('aria-checked',String(selected));option.classList.toggle('is-selected',selected);});}
  function createPicker(){if(document.querySelector('[data-theme-picker]'))return;var picker=document.createElement('div');picker.className='ui-theme-picker';picker.dataset.themePicker='';picker.innerHTML='<button class="ui-theme-picker__trigger" type="button" data-theme-picker-trigger aria-expanded="false" aria-controls="guccangThemePanel"><span class="ui-theme-picker__trigger-mark" aria-hidden="true">◐</span><span data-theme-picker-label></span></button><div class="ui-theme-picker__panel" id="guccangThemePanel" data-theme-picker-panel hidden><p class="ui-theme-picker__title">选择画风</p><div class="ui-theme-picker__options" role="radiogroup" aria-label="网站主题"></div></div>';var options=picker.querySelector('.ui-theme-picker__options');Object.keys(themes).forEach(function(key){var meta=themes[key],option=document.createElement('button');option.className='ui-theme-picker__option';option.type='button';option.dataset.themeOption=key;option.setAttribute('role','radio');option.innerHTML='<span class="ui-theme-picker__preview" aria-hidden="true" style="background:'+meta.colors[0]+';color:'+meta.colors[1]+'"><i style="background:'+meta.colors[0]+'"></i><i style="background:'+meta.colors[1]+'"></i><i style="background:'+meta.colors[2]+'"></i></span><span><strong>'+meta.name+'</strong><small>'+meta.tagline+'</small></span>';options.appendChild(option);});var trigger=picker.querySelector('[data-theme-picker-trigger]'),panel=picker.querySelector('[data-theme-picker-panel]');function setOpen(open){trigger.setAttribute('aria-expanded',String(open));panel.hidden=!open;}trigger.addEventListener('click',function(){setOpen(trigger.getAttribute('aria-expanded')!=='true');});picker.addEventListener('click',function(event){var option=event.target.closest('[data-theme-option]');if(!option)return;applyTheme(option.dataset.themeOption,true);setOpen(false);trigger.focus();});document.addEventListener('click',function(event){if(!picker.contains(event.target))setOpen(false);});document.addEventListener('keydown',function(event){if(event.key==='Escape')setOpen(false);});document.body.appendChild(picker);updatePicker(root.dataset.theme||savedTheme());}
  applyTheme(savedTheme(),false);
  function ready(){createPicker();var search=document.getElementById('search');if(search){search.addEventListener('input',function(){var query=search.value.trim().toLowerCase();document.querySelectorAll('.blog-card').forEach(function(card){card.hidden=!card.textContent.toLowerCase().includes(query);});});}var viewButton=document.querySelector('[data-toggle-view]');if(viewButton)viewButton.addEventListener('click',function(){var grid=document.querySelector('.blog-grid');if(grid)grid.classList.toggle('list-view');});var bubble=document.getElementById('bubble'),sidebar=document.getElementById('sidebar-container');if(bubble&&sidebar){var collapsed=true;try{collapsed=localStorage.getItem('guccang-reader-sidebar')!=='open';}catch(_error){}sidebar.classList.toggle('hide-sidebar',collapsed);bubble.setAttribute('aria-expanded',String(!collapsed));bubble.addEventListener('click',function(){var hide=!sidebar.classList.contains('hide-sidebar');sidebar.classList.toggle('hide-sidebar',hide);bubble.setAttribute('aria-expanded',String(!hide));try{localStorage.setItem('guccang-reader-sidebar',hide?'closed':'open');}catch(_error){}});}document.querySelectorAll('.editor-form').forEach(bindEditor);}
  function bindEditor(form){var textarea=form.querySelector('textarea[name="content"]'),preview=form.closest('.editor-panel')&&form.closest('.editor-panel').querySelector('.preview'),timer;if(textarea&&preview)textarea.addEventListener('input',function(){clearTimeout(timer);timer=setTimeout(async function(){var response=await fetch('/preview',{method:'POST',body:new URLSearchParams({content:textarea.value})});if(response.ok)preview.innerHTML=(await response.json()).html;},180);});var media=form.querySelector('.media-input');if(media&&textarea)media.addEventListener('change',async function(){var file=media.files&&media.files[0];if(!file)return;var response=await fetch('/media?filename='+encodeURIComponent(file.name),{method:'POST',headers:{'content-type':file.type||'application/octet-stream'},body:file});if(!response.ok)return alert(await response.text());var result=await response.json(),start=textarea.selectionStart,end=textarea.selectionEnd;textarea.setRangeText(result.markdown,start,end,'end');textarea.dispatchEvent(new Event('input'));});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
})();
`
