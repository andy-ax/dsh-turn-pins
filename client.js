/**
 * dsh-turn-pins — browser half.
 *
 * 做三件事：
 *   1. 给每条回复（div[data-chat-group-part="response"]）的右上角注入一个钉选按钮，悬停才出现；
 *   2. 钉选后把 `data-chat-turn`、摘要文字、时间存进 localStorage，并在左上角挂一个可拖拽的列表；
 *   3. 点列表项滚回那一轮并高亮；那一轮若还没被加载，分两次点击后再去点宿主的「加载更早」。
 *
 * 不依赖 React、不注册 slot、不改宿主节点结构：只在聊天流里追加自己的按钮，
 * 自己那块 UI 挂在 body 上。所有状态都在浏览器本地。
 */

window.__ModuleLoader__.load({
  id: 'dsh-turn-pins',
  factory() {
    'use strict';

    const PKG = 'dsh-turn-pins';
    const KEY_PINS = PKG + '/v1/pins';
    const KEY_POS = PKG + '/v1/pos';
    const STYLE_ID = PKG + '-style';
    const MARK = 'data-turn-pins-btn';
    const HINT_FLAG = PKG + '/v1/hint-shown';
    /** 钉选上限：超过就提示删一条，避免列表无限长 */
    const MAX_PINS = 20;

    const TURN_SEL = '[data-chat-group-part="response"][data-chat-turn]';
    const PIN_SVG =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 17.5V22"/><path d="M8.5 2.5h7l-1.2 6.2 3.7 3.3v1.5H6v-1.5l3.7-3.3L8.5 2.5z"/></svg>';
    const PEN_SVG =
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
    /** 备注长度上限 */
    const NOTE_MAX = 60;

    /* ---------------- 样式 ---------------- */
    // 颜色优先用 DSH 自己的变量（--dsw-alias-*），读不到才用回退值；
    // 深浅色靠宿主挂在 body 上的 data-ds-dark-theme 切换。
    const CSS = `
:root{
  --tp-bg: var(--dsw-alias-bg-overlay, #ffffff);
  --tp-line: var(--dsw-alias-border-l2, rgba(0,0,0,.10));
  --tp-text: var(--dsw-alias-label-primary, #1c1e21);
  --tp-dim: var(--dsw-alias-label-secondary, #6b7076);
  --tp-hover: rgba(0,0,0,.05);
  --tp-accent: #6ab0ff;
  --tp-pin: #6b7076;
  --tp-shadow: 0 2px 8px rgba(0,0,0,.10), 0 8px 28px rgba(0,0,0,.10);
}
body[data-ds-dark-theme]{
  --tp-bg: var(--dsw-alias-bg-overlay, #1d2026);
  --tp-line: var(--dsw-alias-border-l2, rgba(255,255,255,.12));
  --tp-text: var(--dsw-alias-label-primary, #e6e8eb);
  --tp-dim: var(--dsw-alias-label-secondary, #9aa0a8);
  --tp-hover: rgba(255,255,255,.07);
  --tp-accent: #7aaaff;
  --tp-pin: #b3b8bf;
  --tp-shadow: 0 2px 8px rgba(0,0,0,.45), 0 10px 32px rgba(0,0,0,.45);
}

/* hidden 属性会被下面 display:grid/flex 覆盖，必须显式压回去。
   只作用于本插件自己的两个节点，不用全局 [hidden]，避免误伤宿主 UI。 */
.${PKG}-ball[hidden], .${PKG}-panel[hidden]{display:none !important}

/* DSH 有一条全局 @supports 规则给所有元素套 corner-shape:superellipse(1.5)，
   会把正圆变成超椭圆。本插件自己的节点显式改回圆形。 */
.${PKG}-ball, .${PKG}-panel, .${PKG}-num, .${PKG}-btn, .${PKG}-ball .dot{
  corner-shape: round;
}

/* 回复块的基础样式：你最初给的三条，迁移时漏了，现在补上 */
div[data-chat-group-part="response"]{
  padding:5px 10px;
  border-radius:5px;
  transition:box-shadow .15s;
}

/* 回复块悬停高亮（你最初给的那条，原 #333 在深色下看不见，改成带色相的） */
div[data-chat-group-part="response"]:hover{
  box-shadow:0 0 0 1px color-mix(in srgb, var(--tp-accent) 26%, transparent),
             0 0 12px color-mix(in srgb, var(--tp-accent) 14%, transparent);
}

/* 悬停才出现的钉选按钮：无背景、无边框，只靠颜色和形状 */
.${PKG}-btn{
  position:absolute; top:2px; right:2px;
  width:26px; height:26px; padding:0;
  border:none; background:none;
  color:var(--tp-pin);
  opacity:0; cursor:pointer;
  display:grid; place-items:center;
  transition:opacity .12s, transform .12s;
}
div[data-chat-group-part="response"]:hover .${PKG}-btn{opacity:.65}
.${PKG}-btn:hover{opacity:1; transform:scale(1.12)}
.${PKG}-btn[data-pinned="1"]{opacity:1}
.${PKG}-btn svg{display:block; transform:rotate(45deg)}
.${PKG}-btn[data-pinned="1"] svg{fill:currentColor; fill-opacity:.85}

/* 本插件的所有节点统一用 border-box：
   否则给行写内联 height 会额外加上 padding，量出来的高度和实际渲染不一致，收缩动画就会失效 */
.${PKG}-root, .${PKG}-root *{box-sizing:border-box}

/* 滚动到的那一轮：在列表里高亮，长列表里能对上位置 */
.${PKG}-item.is-current{background:color-mix(in srgb, var(--tp-accent) 12%, transparent)}
.${PKG}-item.is-current .${PKG}-num{
  color:var(--tp-accent);
  background:color-mix(in srgb, var(--tp-accent) 20%, transparent);
}

/* 拖拽排序 */
.${PKG}-item.is-dragging{
  background:var(--tp-bg);position:relative;z-index:2;cursor:grabbing;
  box-shadow:0 6px 18px rgba(0,0,0,.28);opacity:.95;
}
.${PKG}-item.is-drop-before{box-shadow:inset 0 2px 0 var(--tp-accent)}
.${PKG}-item.is-drop-after{box-shadow:inset 0 -2px 0 var(--tp-accent)}

/* 短暂提示（上限提醒等） */
.${PKG}-notice{
  position:fixed; z-index:62; padding:6px 10px; border-radius:6px;
  background:var(--tp-text); color:var(--tp-bg); font-size:12px; line-height:1.4;
  box-shadow:var(--tp-shadow); opacity:0; transition:opacity .18s ease; pointer-events:none;
}
.${PKG}-notice[data-show="1"]{opacity:1}

/* 首次使用提示 */
.${PKG}-hint{
  position:fixed;z-index:61;max-width:230px;padding:8px 12px;border-radius:8px;
  background:var(--tp-bg);border:1px solid var(--tp-line);box-shadow:var(--tp-shadow);
  color:var(--tp-text);font-size:12.5px;line-height:1.5;
  opacity:0;transition:opacity .2s ease;pointer-events:none;
}
.${PKG}-hint[data-show="1"]{opacity:1}

/* 跳转高亮 */
.${PKG}-flash{animation:${PKG}-flash 1.2s ease-out}
@keyframes ${PKG}-flash{
  0%{outline:2px solid var(--tp-accent); outline-offset:3px; background:color-mix(in srgb, var(--tp-accent) 10%, transparent)}
  100%{outline:2px solid transparent; outline-offset:3px; background:transparent}
}

/* 浮动面板 */
.${PKG}-root{
  /* 层级要压过聊天内容、又必须低于宿主的浮层：
     内容区 ≤40，面板内浮层 100，设置弹窗 900/1000，菜单 1100。
     选 60 落在这个空档里，宿主弹窗打开时就不会被我们盖住。 */
  position:fixed; z-index:60; font-size:13px;
  font-family:inherit; line-height:1.6;
}
.${PKG}-ball{
  width:44px; height:44px; min-width:44px; min-height:44px; flex:none;
  padding:0; border-radius:50%;
  background:var(--tp-bg); border:1px solid var(--tp-line);
  box-shadow:var(--tp-shadow);
  color:var(--tp-pin); cursor:grab;
  display:grid; place-items:center; position:relative;
  transform-origin:top left;
  transition:transform .45s cubic-bezier(.4,0,.2,1), opacity .3s, color .12s;
}
.${PKG}-ball:hover{color:var(--tp-accent)}
.${PKG}-ball .ico{display:grid; place-items:center; transform:translateY(1px)}
.${PKG}-ball .ico svg{transform:rotate(45deg); fill:none}
.${PKG}-ball .dot{
  position:absolute; top:-1px; right:-1px; width:10px; height:10px; border-radius:50%;
  background:var(--tp-accent); box-shadow:0 0 0 2px var(--tp-bg);
}
.${PKG}-panel{
  width:262px; background:var(--tp-bg);
  /* 边框改用 1px 阴影描边：真实边框会占 2px，收起第一段就收不到 44px */
  box-shadow:0 0 0 1px var(--tp-line), var(--tp-shadow);
  border-radius:12px;
  position:relative;
  overflow:hidden; max-height:52vh; display:flex; flex-direction:column;
  transform-origin:top left;
  transition:transform .45s cubic-bezier(.4,0,.2,1), opacity .3s;
}
.${PKG}-head{
  display:flex; align-items:center; gap:8px;
  /* 高度写死 44px：和收起后的圆同高，第二段只变宽度，高度不跳 */
  height:44px; padding:0 8px 0 12px;
  border-bottom:1px solid var(--tp-line); flex:none;
  cursor:grab; user-select:none;
}
.${PKG}-title{font-size:12.5px; color:var(--tp-dim); white-space:nowrap}
.${PKG}-title b{color:var(--tp-text); font-weight:600}
.${PKG}-grow{flex:1}
.${PKG}-head button{
  background:none; border:none; color:var(--tp-dim); cursor:pointer;
  width:24px; height:24px; border-radius:6px; display:grid; place-items:center;
  font-size:13px; transition:background .12s, color .12s;
}
.${PKG}-head button:hover{background:var(--tp-hover); color:var(--tp-text)}
.${PKG}-list{
  overflow:auto; padding:4px;
  /* 禁止选中：否则拖动排序时会变成「选文字」 */
  user-select:none; -webkit-user-select:none;
}

/* ===== 两段式收起 / 展开动画 =====
   第一段：列表高度收到 0（只剩头部）
   第二段：头部收成正圆，文字淡出、图钉图标淡入
   展开是相反顺序。 */
.${PKG}-list.is-collapsing{
  transition:height .42s cubic-bezier(.4,0,.2,1),padding .42s cubic-bezier(.4,0,.2,1),opacity .3s ease;
  overflow:hidden; padding-top:0; padding-bottom:0;
}
.${PKG}-panel.is-morphing{
  transition:width .38s cubic-bezier(.4,0,.2,1),
             height .38s cubic-bezier(.4,0,.2,1),
             border-radius .38s cubic-bezier(.4,0,.2,1),
             background-color .3s ease;
  /* 必须写死 22px（44 的一半）。写 50% 会按宽高各自计算，宽高不同步变化时就成了椭圆 */
  border-radius:22px;
}
.${PKG}-panel.is-morphing .${PKG}-head{
  border-bottom-color:transparent;
  /* 保留左侧 12px：去掉它会让「钉选」文字往左跳 */
  padding:0 8px 0 12px;
}
.${PKG}-panel.is-morphing .${PKG}-head > *{opacity:0; transition:opacity .12s ease}
.${PKG}-panel.is-morphing .${PKG}-list{opacity:0}

/* 收成正圆后出现的图钉图标：固定在左上角（也就是最终圆的中心） */
.${PKG}-morph-icon{
  position:absolute; left:0; top:0; display:grid; place-items:center;
  color:var(--tp-pin); opacity:0; pointer-events:none;
  transition:opacity .18s ease;
}
.${PKG}-morph-icon svg{transform:rotate(45deg); display:block}
.${PKG}-panel.is-morphing .${PKG}-morph-icon{opacity:1; transition-delay:.2s}

/* 列表条目 */
.${PKG}-item{
  display:grid; grid-template-columns:22px 1fr 20px; gap:8px; align-items:start;
  padding:7px 8px; border-radius:8px; cursor:pointer; transition:background .12s;
}
.${PKG}-item:hover{background:var(--tp-hover)}
.${PKG}-item.is-leaving{
  overflow:hidden; pointer-events:none;
  transition:height .2s ease, opacity .08s linear .12s, margin .2s ease;
  opacity:0; margin-top:0; margin-bottom:0;
}

/* 序号：平时显示轮次，悬停时数字淡出、铅笔淡入 —— 点它编辑备注 */
.${PKG}-num{
  width:20px; height:20px; border-radius:50%; margin-top:2px;
  display:grid; place-items:center; font-size:10.5px; font-weight:600;
  color:var(--tp-accent);
  background:color-mix(in srgb, var(--tp-accent) 14%, transparent);
  position:relative;
}
.${PKG}-num .n{line-height:1}
.${PKG}-num .pen{
  position:absolute; inset:0; display:grid; place-items:center;
  opacity:0; transition:opacity .12s; color:var(--tp-dim);
}
.${PKG}-item:hover .${PKG}-num .n{opacity:0}
.${PKG}-item:hover .${PKG}-num .pen{opacity:1}

/* 有备注：备注顶替摘要的位置，原摘要降成一行灰小字 */
.${PKG}-item .${PKG}-note{
  color:var(--tp-text); font-weight:600; line-height:1.45;
  display:-webkit-box; -webkit-line-clamp:1; -webkit-box-orient:vertical; overflow:hidden;
}
.${PKG}-item.has-note .${PKG}-sum{
  color:var(--tp-dim); font-size:11.5px; -webkit-line-clamp:1; margin-top:1px;
}

/* 编辑态：整行只留输入框，序号和 ✕ 先藏起来 */
.${PKG}-item.is-editing{cursor:default; background:var(--tp-hover); grid-template-columns:1fr}
.${PKG}-item.is-editing .${PKG}-num,.${PKG}-item.is-editing .${PKG}-del{display:none}
.${PKG}-edit{
  width:100%; box-sizing:border-box; font:inherit; font-size:12.5px; line-height:1.5;
  color:var(--tp-text); background:var(--tp-bg);
  border:1px solid var(--tp-accent); border-radius:6px; padding:4px 6px; outline:none;
  user-select:text; -webkit-user-select:text;
}
.${PKG}-edit::placeholder{color:var(--tp-dim)}
.${PKG}-edit-hint{font-size:11px; color:var(--tp-dim); margin-top:3px}

/* 未加载：序号变灰（这条之前被截断过，别再动） */
.${PKG}-item[data-unloaded="1"] .${PKG}-num{
  color:var(--tp-dim);
  background:color-mix(in srgb, var(--tp-dim) 16%, transparent);
}
.${PKG}-body{min-width:0}
.${PKG}-sum{
  color:var(--tp-text); display:-webkit-box; -webkit-line-clamp:2;
  -webkit-box-orient:vertical; overflow:hidden; line-height:1.45;
}
.${PKG}-time{color:var(--tp-dim); font-size:11.5px; margin-top:2px}
.${PKG}-del{
  background:none; border:none; color:var(--tp-dim); cursor:pointer;
  opacity:0; width:20px; height:20px; border-radius:5px;
  display:grid; place-items:center; font-size:12px; transition:opacity .12s, color .12s;
}
.${PKG}-item:hover .${PKG}-del{opacity:1}
.${PKG}-del:hover{color:#e5484d}
.${PKG}-item[data-confirm="1"]{
  background:color-mix(in srgb, var(--tp-accent) 12%, transparent);
}
.${PKG}-item[data-confirm="1"] .${PKG}-sum,
.${PKG}-item[data-loading="1"] .${PKG}-sum{color:var(--tp-accent); -webkit-line-clamp:1}
`;

    /* ---------------- 小工具 ---------------- */
    const readJson = (key, fallback) => {
      try {
        const raw = localStorage.getItem(key);
        if (raw === null) return fallback;
        return JSON.parse(raw);
      } catch {
        return fallback;
      }
    };

    const writeJson = (key, value) => {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (error) {
        console.error('[' + PKG + '] 写入本地存储失败', error);
        return false;
      }
    };

    /** 页面身份：去掉 token 后的 URL，用来把钉选按会话分开存。 */
    const pageKey = () => {
      try {
        const u = new URL(location.href);
        u.searchParams.delete('token');
        return u.pathname + u.search + u.hash;
      } catch {
        return 'default';
      }
    };

    /**
     * 当前会话 id。
     *
     * 钉选是「某个会话里的某几轮」，必须按会话分开存，否则切到别的对话时
     * 列表还显示上一个对话的钉选（宿主切会话不改 URL，按 URL 分桶分不开）。
     * 服务拿不到时退回 URL 分桶，至少同一次会话刷新还在。
     */
    let sessionKey = null;

    /**
     * 当前会话的身份标识，多路兜底。
     *
     * 为什么不能只靠一个来源：实测宿主的 sessions 服务在这个版本里不一定拿得到，
     * 拿不到就会退回 URL 分桶，而宿主切会话不改 URL —— 于是切完还显示上一个对话的钉选。
     *
     * 取值顺序：
     *   1. sessions 服务里的 current
     *   2. 右侧栏服务的 mounted
     *   3. DOM 指纹：第一条消息的 data-chat-flow-key（切会话会换，重载不变）
     *   4. URL（最后兜底）
     */
    const readSessionId = (ctx) => {
      const asText = (value) => {
        if (value === undefined || value === null || value === '') return null;
        return String(value);
      };

      try {
        const sessions = ctx && ctx.get ? ctx.get('sessions') : null;
        const current = sessions && sessions.list && sessions.list.getSnapshot
          ? sessions.list.getSnapshot().current
          : null;
        const id = asText(current);
        if (id !== null) return { key: id, from: 'sessions' };
      } catch {
        /* 服务不可用就走下一路 */
      }

      try {
        const sidebar = ctx && ctx.get ? ctx.get('sidebarRight') : null;
        const mounted = sidebar && sidebar.mounted && sidebar.mounted.getSnapshot
          ? sidebar.mounted.getSnapshot()
          : null;
        const id = asText(mounted);
        if (id !== null) return { key: id, from: 'sidebarRight' };
      } catch {
        /* 同上 */
      }

      // DOM 指纹：第一条消息的 key 在同一会话里稳定、换会话就变
      try {
        const firstNode = document.querySelector('[data-chat-flow-key]');
        const flowKey = firstNode ? asText(firstNode.getAttribute('data-chat-flow-key')) : null;
        if (flowKey !== null) return { key: 'flow:' + flowKey, from: 'dom' };
      } catch {
        /* 忽略 */
      }

      return { key: null, from: 'none' };
    };

    /** 上一次识别到会话身份的来源，用于诊断输出。 */
    let sessionFrom = 'none';

    const scopeKey = () => sessionKey || pageKey();
    const pinsKey = () => KEY_PINS + ':' + scopeKey();
    const posKey = () => KEY_POS + ':' + scopeKey();

    const turnElement = (turn) =>
      document.querySelector('[data-chat-group-part="response"][data-chat-turn="' + turn + '"]');

    const clamp = (v, lo, hi) => Math.min(Math.max(lo, v), hi);

    const hhmm = () => {
      const d = new Date();
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    };

    const summarize = (el) => {
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      return text.length > 70 ? text.slice(0, 70) + '…' : text;
    };

    /* ---------------- 主逻辑 ---------------- */
    function apply(context) {
      const disposers = [];
      const own = (fn) => {
        if (typeof fn === 'function') disposers.push(fn);
      };

      /* --- 样式 --- */
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
      own(() => style.remove());

      /* --- 状态 --- */
      const initial = readSessionId(context);
      sessionKey = initial.key;
      sessionFrom = initial.from;
      let pins = readJson(pinsKey(), []);
      if (!Array.isArray(pins)) pins = [];
      let pos = readJson(posKey(), { x: 72, y: 76 });
      if (typeof pos !== 'object' || pos === null) pos = { x: 72, y: 76 };
      let open = true;

      /* --- DOM 骨架 --- */
      const root = document.createElement('div');
      root.className = PKG + '-root';
      root.hidden = true;

      const ball = document.createElement('button');
      ball.type = 'button';
      ball.className = PKG + '-ball';
      ball.title = '展开钉选列表';
      ball.innerHTML =
        '<span class="ico">' + PIN_SVG + '</span><span class="dot"></span>';

      const panel = document.createElement('div');
      panel.className = PKG + '-panel';
      panel.innerHTML =
        '<div class="' + PKG + '-head">' +
        '<span class="' + PKG + '-title">钉选 · <b data-count>0</b></span>' +
        '<span class="' + PKG + '-grow"></span>' +
        '<button type="button" data-collapse title="收起">—</button>' +
        '</div>' +
        '<div class="' + PKG + '-list"></div>' +
        '<span class="' + PKG + '-morph-icon"></span>';

      root.append(ball, panel);
      own(() => root.remove());

      /**
       * 浮层挂在 body 上，全站只一份，不随会话视图重建。
       *
       * 为什么不做成每个会话一份：宿主切对话会重建会话视图，跟着挂就要跟着搬，
       * 搬的过程容易漏（实测就出现过挂上之后不显示）。共用一份，切换时只换内容。
       * 代价是一次会话切换要做一次列表重建，几十条钉子也就毫秒级。
       */
      document.body.appendChild(root);

      /** 当前是不是在会话视图里（设置页、欢迎页这类地方不显示浮层）。 */
      const inConversation = () => document.querySelector('[data-slot="main.conversation"]') !== null;

      const ensureMounted = () => {
        if (root.parentNode !== document.body) document.body.appendChild(root);
        return inConversation();
      };

      const listEl = panel.querySelector('.' + PKG + '-list');
      const headEl = panel.querySelector('.' + PKG + '-head');
      const countEl = panel.querySelector('[data-count]');

      /* --- 位置 --- */
      const applyPos = () => {
        const w = open ? 262 : 44;
        pos.x = clamp(pos.x, 8, Math.max(8, window.innerWidth - w - 8));
        pos.y = clamp(pos.y, 8, Math.max(8, window.innerHeight - 60));
        root.style.left = pos.x + 'px';
        root.style.top = pos.y + 'px';
      };

      /* --- 拖拽：把手可能是按钮本身（小球），只挡把手内部的其它按钮 --- */
      const draggable = (handle, onClick) => {
        let drag = null;
        const down = (e) => {
          if (e.button !== 0) return;
          const inner = e.target.closest ? e.target.closest('button') : null;
          if (inner !== null && inner !== handle) return;
          drag = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y, moved: false };
          try {
            handle.setPointerCapture(e.pointerId);
          } catch {
            /* 老浏览器忽略 */
          }
        };
        const move = (e) => {
          if (drag === null) return;
          const dx = e.clientX - drag.sx;
          const dy = e.clientY - drag.sy;
          if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
          drag.moved = true;
          pos.x = drag.ox + dx;
          pos.y = drag.oy + dy;
          applyPos();
        };
        const up = (e) => {
          if (drag === null) return;
          const moved = drag.moved;
          drag = null;
          try {
            handle.releasePointerCapture(e.pointerId);
          } catch {
            /* 忽略 */
          }
          if (moved) writeJson(posKey(), pos);
          else if (onClick) onClick();
        };
        handle.addEventListener('pointerdown', down);
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        own(() => {
          handle.removeEventListener('pointerdown', down);
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
        });
      };

      /* --- 渲染 --- */
      const persist = () => writeJson(pinsKey(), pins);

      const render = (opts) => {
        // 动画进行中不要重排：否则收起/展开会被列表重建打断
        if (animating) return;
        if (!ensureMounted()) {
          root.hidden = true;
          listEl.textContent = '';
          return;
        }
        root.hidden = pins.length === 0;
        if (root.hidden) {
          // 隐藏时也要清空列表：否则切会话后旧条目还留在 DOM 里
          listEl.textContent = '';
          return;
        }

        countEl.textContent = String(pins.length);
        ball.hidden = open;
        panel.hidden = !open;
        requestAnimationFrame(() => {
          if (open) {
            panel.style.transform = 'scale(1)';
            panel.style.opacity = '1';
          } else {
            ball.style.transform = 'scale(1)';
            ball.style.opacity = '1';
          }
        });
        applyPos();

        const oldHeight = listEl.getBoundingClientRect().height;
        listEl.textContent = '';
        listEl.scrollTop = 0;
        pins.forEach((pin) => {
          const item = document.createElement('div');
          item.className = PKG + '-item';
          item.setAttribute('data-turn', pin.turn);
          // 灰不灰以 DOM 实况为准：不在页面上就是「未加载」，
          // 不依赖 localStorage 里记着的旧状态（那会一刷新就显示错）。
          const present = turnElement(pin.turn) !== null;
          pin.loaded = present;
          item.setAttribute('data-unloaded', present ? '0' : '1');

          const num = document.createElement('div');
          num.className = PKG + '-num';
          num.title = '点这里改备注';
          const numText = document.createElement('span');
          numText.className = 'n';
          numText.textContent = pin.turn;
          const pen = document.createElement('span');
          pen.className = 'pen';
          pen.innerHTML = PEN_SVG;
          num.append(numText, pen);

          const body = document.createElement('div');
          body.className = PKG + '-body';
          const sum = document.createElement('div');
          sum.className = PKG + '-sum';
          sum.textContent = pin.sum;
          const time = document.createElement('div');
          time.className = PKG + '-time';
          time.textContent = pin.time;

          if (pin.note) {
            // 有备注：备注顶替摘要的位置，原摘要降成一行灰字
            item.classList.add('has-note');
            const noteEl = document.createElement('div');
            noteEl.className = PKG + '-note';
            noteEl.textContent = pin.note;
            noteEl.title = pin.note;
            body.append(noteEl, sum, time);
          } else {
            body.append(sum, time);
          }

          // 点序号 = 编辑备注；stopPropagation 保证不触发跳转
          num.addEventListener('click', (event) => {
            event.stopPropagation();
            editNote(pin, item, body);
          });

          const del = document.createElement('button');
          del.type = 'button';
          del.className = PKG + '-del';
          del.textContent = '✕';
          del.title = '取消钉选';
          del.addEventListener('click', (e) => {
            e.stopPropagation();
            if (item.classList.contains('is-leaving')) return;
            item.classList.add('is-leaving');
            // 先量这一行当前高度，切成像素再收到 0。
            // 这样观感是「列表缩短、文字被裁掉」，而不是「文字先没、列表再跳」。
            item.style.height = item.getBoundingClientRect().height + 'px';
            void item.offsetHeight;
            item.style.height = '0px';
            setTimeout(() => {
              pins = pins.filter((p) => p.turn !== pin.turn);
              markButton(pin.turn, false);
              persist();
              render({ quiet: true });
            }, 200);
          });

          item.append(num, body, del);
          item.addEventListener('click', () => onItemClick(pin, sum, item));
          makeRowDraggable(item, pin);
          listEl.appendChild(item);
        });

        refreshCurrentHighlight();

        // 长度变化时补一段高度过渡，避免会话切换后列表“跳”一下。
        // quiet 用于删单条：那一行自己已经在收，整体再动一次会显得乱。
        if (opts === undefined || !opts.quiet) animateListHeight(oldHeight);
      };

      /**
       * 列表高度过渡：先从旧高度过渡到新高度，结束后交还给 auto。
       *
       * 为什么不能直接写 transition:height + height:auto —— auto 不能过渡。
       * 所以先量旧高、切成像素、再量新高、过渡过去，最后清掉内联样式。
       */
      const animateListHeight = (from) => {
        const to = listEl.scrollHeight;
        const heightChanged = from > 0 && Math.abs(to - from) >= 2;

        listEl.style.transition = 'none';
        listEl.style.opacity = '0.55';                       // 换内容时淡一下，避免硬切
        if (heightChanged) listEl.style.height = from + 'px';
        void listEl.offsetHeight;                            // 强制回流，让下面的过渡生效
        listEl.style.transition = heightChanged
          ? 'height .26s cubic-bezier(.22,1,.36,1), opacity .24s ease'
          : 'opacity .2s ease';
        if (heightChanged) listEl.style.height = to + 'px';
        listEl.style.opacity = '1';
        setTimeout(() => {
          listEl.style.transition = '';
          listEl.style.height = '';
          listEl.style.opacity = '';
        }, 300);
      };

      const markButton = (turn, pinned) => {
        const btn = document.querySelector('.' + PKG + '-btn[' + MARK + '="' + turn + '"]');
        if (btn !== null) btn.setAttribute('data-pinned', pinned ? '1' : '0');
      };

      /** 短暂提示：贴在面板上方，2 秒后自动消失 */
      let noticeTimer = null;
      const notice = (text) => {
        let el = document.querySelector('.' + PKG + '-notice');
        if (el === null) {
          el = document.createElement('div');
          el.className = PKG + '-notice';
          document.body.appendChild(el);
        }
        el.textContent = text;
        el.style.left = pos.x + 'px';
        el.style.top = Math.max(8, pos.y - 40) + 'px';
        el.setAttribute('data-show', '1');
        if (noticeTimer !== null) clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => {
          el.removeAttribute('data-show');
          noticeTimer = setTimeout(() => el.remove(), 260);
        }, 2000);
      };

      /* --- 两段式收起 / 展开动画（和 demo2.html 一致，CSS 属性一条不漏） --- */

      /** 圆的直径：和小球一致，交接时不会跳尺寸 */
      const CIRCLE = 44;
      /** 面板展开宽度，和 CSS 里的 262px 对应 */
      const PANEL_W = 262;

      const morphIconEl = panel.querySelector('.' + PKG + '-morph-icon');
      morphIconEl.innerHTML = PIN_SVG;
      let animating = false;

      /** 形变图标固定在左上角，尺寸等于最终的圆 */
      const layoutMorph = () => {
        morphIconEl.style.width = CIRCLE + 'px';
        morphIconEl.style.height = CIRCLE + 'px';
      };

      /** 清掉动画期间写的内联样式 */
      const clearMorphStyles = () => {
        panel.classList.remove('is-morphing');
        panel.style.width = '';
        panel.style.height = '';
        panel.style.transition = '';
        listEl.classList.remove('is-collapsing');
        listEl.style.height = '';
        listEl.style.opacity = '';
        listEl.style.transition = '';
      };

      /**
       * 收起：两段。
       * 第一段把列表高度收到 0，只留头部；第二段把头部收成正圆，文字换成图钉。
       */
      const animateCollapse = (done) => {
        layoutMorph();

        /* 第一段：列表收到 0 */
        listEl.style.height = listEl.getBoundingClientRect().height + 'px';
        void listEl.offsetHeight;
        listEl.classList.add('is-collapsing');
        listEl.style.height = '0px';
        listEl.style.opacity = '0';

        setTimeout(() => {
          /* 第二段：头部收成圆 */
          const headHeight = headEl.getBoundingClientRect().height;
          panel.style.width = panel.getBoundingClientRect().width + 'px';
          panel.style.height = headHeight + 'px';
          void panel.offsetHeight;
          panel.classList.add('is-morphing');
          panel.style.width = CIRCLE + 'px';
          panel.style.height = CIRCLE + 'px';

          setTimeout(() => {
            clearMorphStyles();
            done();
          }, 420);
        }, 440);
      };

      /** 展开前：让球消失、面板以「正圆」形态出现，作为动画起点 */
      const prepareExpandStart = () => {
        layoutMorph();
        ball.hidden = true;
        panel.hidden = false;
        panel.classList.add('is-morphing');
        panel.style.transition = 'none';
        panel.style.width = CIRCLE + 'px';
        panel.style.height = CIRCLE + 'px';
        listEl.style.height = '0px';
        listEl.style.opacity = '0';
      };

      /**
       * 展开：两段，顺序相反。
       * 第一段把圆展开成「只有头部宽面板」，第二段把列表铺开。
       */
      const animateExpand = (done) => {
        layoutMorph();
        const headHeight = headEl.getBoundingClientRect().height;

        /* 起点：正圆 */
        panel.classList.add('is-morphing');
        panel.style.transition = 'none';
        panel.style.width = CIRCLE + 'px';
        panel.style.height = CIRCLE + 'px';
        listEl.style.height = '0px';
        listEl.style.opacity = '0';
        void panel.offsetHeight;

        /* 第一段：圆 → 头部宽度的面板 */
        panel.style.transition = '';
        panel.style.width = PANEL_W + 'px';
        panel.style.height = headHeight + 'px';

        setTimeout(() => {
          /* 第二段：列表铺开 */
          panel.classList.remove('is-morphing');
          panel.style.width = '';
          panel.style.height = '';
          listEl.classList.add('is-collapsing');
          const target = listEl.scrollHeight;
          listEl.style.height = '0px';
          void listEl.offsetHeight;
          listEl.style.height = target + 'px';
          listEl.style.opacity = '1';

          setTimeout(() => {
            clearMorphStyles();
            done();
          }, 420);
        }, 420);
      };

      /* --- 当前轮高亮（滚动时列表跟着亮） --- */

      let currentTurn = null;
      let watchedHost = null;

      /** 找视口中线附近的那条回复，作为「正在看的那一轮」。 */
      const responseAtCenter = () => {
        const nodes = document.querySelectorAll(TURN_SEL);
        if (nodes.length === 0) return null;
        const host = scrollHost(nodes[0]);
        const hostRect = host.getBoundingClientRect();
        const middle = hostRect.top + hostRect.height / 2;
        let best = null;
        let bestDistance = Infinity;
        for (const node of nodes) {
          const rect = node.getBoundingClientRect();
          if (rect.bottom < hostRect.top || rect.top > hostRect.bottom) continue;   // 不在视口里
          const distance = Math.abs(rect.top + rect.height / 2 - middle);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = node;
          }
        }
        return best;
      };

      /** 只更新行的 class，不重建列表。 */
      const refreshCurrentHighlight = () => {
        if (pins.length === 0 || listEl.childElementCount === 0) return;
        for (const row of listEl.children) {
          const isCurrent = currentTurn !== null && row.getAttribute('data-turn') === currentTurn;
          row.classList.toggle('is-current', isCurrent);
        }
      };

      const updateCurrentTurn = () => {
        const node = responseAtCenter();
        const next = node === null ? null : node.getAttribute('data-chat-turn');
        if (next === currentTurn) return;
        currentTurn = next;
        refreshCurrentHighlight();
      };

      /** 滚动容器可能随会话切换而更换，所以每次挂之前先比一下。 */
      const ensureScrollWatch = () => {
        const probe = document.querySelector(TURN_SEL);
        const host = probe === null ? null : scrollHost(probe);
        if (host === watchedHost) return;
        if (watchedHost !== null) watchedHost.removeEventListener('scroll', onChatScroll);
        watchedHost = host;
        if (watchedHost !== null) watchedHost.addEventListener('scroll', onChatScroll, { passive: true });
      };

      let scrollTimer = null;
      function onChatScroll() {
        if (scrollTimer !== null) return;
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          try {
            updateCurrentTurn();
          } catch (error) {
            console.error('[' + PKG + '] 更新当前轮失败', error);
          }
        }, 120);
      }

      /* --- 备注编辑（点序号进入） --- */

      const editNote = (pin, item, body) => {
        if (item.classList.contains('is-editing')) return;
        item.classList.add('is-editing');

        const input = document.createElement('input');
        input.className = PKG + '-edit';
        input.type = 'text';
        input.maxLength = NOTE_MAX;
        input.value = pin.note || '';
        input.placeholder = '给这一条写个备注（最多 ' + NOTE_MAX + ' 字）';

        const hint = document.createElement('div');
        hint.className = PKG + '-edit-hint';
        hint.textContent = 'Enter 保存 · Esc 取消';

        body.textContent = '';
        body.append(input, hint);
        input.focus();
        input.select();

        let done = false;
        const finish = (save) => {
          if (done) return;
          done = true;
          if (save) {
            const value = input.value.trim().slice(0, NOTE_MAX);
            if (value !== '') pin.note = value;
            else delete pin.note;
            persist();
          }
          item.classList.remove('is-editing');
          render();
        };

        input.addEventListener('keydown', (event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            finish(true);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            finish(false);
          }
        });
        input.addEventListener('click', (event) => event.stopPropagation());
        input.addEventListener('blur', () => finish(true));
      };

      /* --- 拖拽排序 --- */

      /**
       * 让一行可以拖动换顺序。
       *
       * 和「点击跳转」共用一个元素，所以要区分：位移超过 4px 才算拖，
       * 拖过之后这一次 pointerup 不再触发跳转。
       */
      const makeRowDraggable = (item, pin) => {
        let start = null;
        let dragging = false;
        let dropTarget = null;

        const clearMarks = () => {
          item.classList.remove('is-dragging');
          listEl.querySelectorAll('.' + PKG + '-item').forEach((row) => {
            row.classList.remove('is-drop-before', 'is-drop-after');
          });
          dropTarget = null;
        };

        const onDown = (event) => {
          if (event.button !== 0) return;
          if (event.target.closest && event.target.closest('button') !== null) return;   // ✕ 不参与拖拽
          // 序号是「改备注」的入口，从它上面按下不启动拖拽
          if (event.target.closest && event.target.closest('.' + PKG + '-num') !== null) return;
          start = { y: event.clientY };
          dragging = false;
          try {
            item.setPointerCapture(event.pointerId);
          } catch { /* 忽略 */ }
        };

        const onMove = (event) => {
          if (start === null) return;
          const dy = event.clientY - start.y;
          if (!dragging && Math.abs(dy) < 4) return;
          dragging = true;
          item.classList.add('is-dragging');

          // 找插入位置：指针在哪个行的上半/下半
          const rows = [...listEl.querySelectorAll('.' + PKG + '-item')].filter((row) => row !== item);
          clearMarks();
          item.classList.add('is-dragging');
          for (const row of rows) {
            const rect = row.getBoundingClientRect();
            if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
              const after = event.clientY > rect.top + rect.height / 2;
              row.classList.add(after ? 'is-drop-after' : 'is-drop-before');
              dropTarget = { row, after };
              break;
            }
          }
        };

        const onUp = (event) => {
          if (start === null) return;
          const wasDragging = dragging;
          start = null;
          dragging = false;
          try {
            item.releasePointerCapture(event.pointerId);
          } catch { /* 忽略 */ }

          if (!wasDragging) {
            clearMarks();
            return;
          }
          event.preventDefault();
          event.stopPropagation();

          if (dropTarget !== null) {
            const targetTurn = dropTarget.row.getAttribute('data-turn');
            pins = pins.filter((p) => p.turn !== pin.turn);
            let to = pins.findIndex((p) => p.turn === targetTurn);
            if (to < 0) to = pins.length;
            else if (dropTarget.after) to += 1;
            pins.splice(to, 0, pin);
            persist();
            render({ quiet: true });
            return;
          }
          clearMarks();
        };

        item.addEventListener('pointerdown', onDown);
        item.addEventListener('pointermove', onMove);
        item.addEventListener('pointerup', onUp);
        own(() => {
          item.removeEventListener('pointerdown', onDown);
          item.removeEventListener('pointermove', onMove);
          item.removeEventListener('pointerup', onUp);
        });
      };

      /* --- 快捷键：Alt+P 钉住正在看的那一轮 --- */

      const onKeydown = (event) => {
        if (!event.altKey) return;
        if (event.ctrlKey || event.metaKey) return;
        const key = event.key || '';
        if (key.toLowerCase() !== 'p' && event.code !== 'KeyP') return;
        event.preventDefault();
        const node = responseAtCenter();
        if (node === null) return;
        const turn = node.getAttribute('data-chat-turn');
        if (turn === null) return;
        togglePin(turn, node);
      };
      document.addEventListener('keydown', onKeydown);
      own(() => document.removeEventListener('keydown', onKeydown));

      /* --- 首次使用提示：只出现一次，3.5 秒后自动消失 --- */

      const showFirstRunHint = () => {
        try {
          if (localStorage.getItem(HINT_FLAG) === '1') return;
        } catch { /* 读不到就不显示 */ }
        if (pins.length > 0) return;

        const hint = document.createElement('div');
        hint.className = PKG + '-hint';
        hint.textContent = '把鼠标移到任意回复上，右上角会出现图钉，点它就能钉住这一轮（快捷键 Alt+P）。';
        document.body.appendChild(hint);

        const place = () => {
          hint.style.left = pos.x + 'px';
          hint.style.top = pos.y + 'px';
        };
        place();
        // 用定时器而不是 rAF：rAF 在后台标签页/无头环境可能不触发，提示就一直透明着
        setTimeout(() => hint.setAttribute('data-show', '1'), 20);

        const hide = () => {
          hint.removeAttribute('data-show');
          setTimeout(() => hint.remove(), 260);
        };
        setTimeout(hide, 3500);
        try {
          localStorage.setItem(HINT_FLAG, '1');
        } catch { /* 写不进去下次再提示 */ }
      };

      /* --- 跳转 --- */
      const flash = (el) => {
        el.classList.remove(PKG + '-flash');
        void el.offsetWidth;
        el.classList.add(PKG + '-flash');
        setTimeout(() => el.classList.remove(PKG + '-flash'), 1600);
      };

      /**
       * 滚动到目标并高亮。
       *
       * 为什么滚三次：宿主在「加载更早」时会做位置保持（它先记下当前阅读位置，
       * 加载完再还原），会把我们这一次 scrollIntoView 抵消掉。只滚一次常常看着像没反应。
       * 立刻滚一次 + 两次延后补滚，能压过宿主的还原；都失败也不会有害。
       */
      /**
       * 目标所在的那个「真能滚」的祖先。
       *
       * 不能只认 data-conversation-scroll：实测它在真实 DOM 里可能只是个包裹层，
       * 真正 overflow:auto 的是里面那层。所以从目标往上走，找第一个
       * overflowY 是 auto/scroll 且内容确实超出的祖先；找不到再退回属性/文档根。
       */
      const scrollHost = (el) => {
        const candidates = [];
        const push = (node) => {
          if (node !== null && node !== undefined && !candidates.includes(node)) candidates.push(node);
        };

        // 候选 1：从目标往上，第一个 overflow 能滚且内容确实超出的祖先
        let node = el !== undefined && el !== null ? el.parentElement : null;
        while (node !== null && node !== document.body && node !== document.documentElement) {
          const style = getComputedStyle(node);
          if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
            push(node);
          }
          node = node.parentElement;
        }
        // 候选 2/3：宿主给的标记属性、以及它内部那层真正滚动的容器
        push(document.querySelector('[data-conversation-scroll]'));
        push(el !== undefined && el !== null ? el.closest('[class*="_scroll"]') : null);
        push(document.scrollingElement);

        // 选第一个「确实能滚」的
        for (const c of candidates) {
          if (c.scrollHeight > c.clientHeight + 4) return c;
        }
        return candidates[0] || document.documentElement;
      };

      /** 「提问」节点：同一轮里不带 data-chat-group-part 的那个（response / reasoning 才带）。 */
      const requestElFor = (turn) => {
        const nodes = document.querySelectorAll('[data-chat-turn="' + turn + '"]');
        for (const node of nodes) {
          if (!node.hasAttribute('data-chat-group-part')) return node;
        }
        return null;
      };

      /**
       * 滚到目标并高亮。
       *
       * 不用 scrollIntoView：目标在自己的滚动容器里，scrollIntoView 会被宿主的
       * 「跟随底部」「位置保持」逻辑覆盖，实测滚了等于没滚。
       *
       * 改成自校正：滚一次 → 重新量偏移 → 没对齐就再滚，最多 8 次。
       * 不管宿主要插多久、什么时候还原位置，最后都会收敛到「目标距顶部 12px」。
       */
      /**
       * 滚到这一轮，让「提问 + 回答首屏」一起可见。
       *
       * 对齐规则：
       *   - 提问比容器的一半矮 → 提问顶到 12px，提问下面就是回答，一屏看全提问 + 回答开头
       *   - 提问超过容器一半高 → 提问占上半个屏，回答从上半个屏的分界处开始
       *   - 找不到提问（只有回答）→ 回答顶到 12px
       *
       * 滚法：直接写容器的 scrollTop，然后重新量偏移修正，最多 8 轮。
       * 为什么不用 scrollIntoView：目标在自己的滚动容器里，会被宿主的
       * 「跟随底部」「位置保持」逻辑覆盖，实测滚了等于没滚。
       */
      /**
       * 打断宿主的「跟随底部」。
       *
       * 宿主在滚动容器上以捕获方式监听 wheel / touchstart / pointerdown / keydown，
       * 收到任意一个就把「跟随底部」关掉，之后程序滚动才留得住。
       * 我们点的是左上角列表，不在聊天区里，宿主收不到任何阅读意图 —— 所以必须自己发一个。
       * 源码里没有 isTrusted 检查，合成的原生事件有效。
       */
      const breakTailFollow = (host) => {
        const fire = (event) => {
          try {
            host.dispatchEvent(event);
          } catch {
            /* 个别事件构造失败就算了，下面几种互为备份 */
          }
        };
        fire(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, button: 0, isPrimary: true }));
        fire(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 1, button: 0, isPrimary: true }));
        fire(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 0, deltaMode: 0 }));
      };

      const jumpTo = (el, turn) => {
        const host = scrollHost(el);
        breakTailFollow(host);
        const marked = document.querySelector('[data-conversation-scroll]');
        if (marked !== null && marked !== host) breakTailFollow(marked);
        const answer = el;
        const request = turn !== undefined && turn !== null ? requestElFor(turn) : null;
        if (request !== null) flash(request);
        flash(answer);

        const anchor = () => {
          const hostRect = host.getBoundingClientRect();
          const pad = 12;
          if (request === null) return { node: answer, offset: pad };

          const usable = Math.max(0, host.clientHeight - pad * 2);
          const requestTall = request.getBoundingClientRect().height;
          if (requestTall > usable / 2) {
            // 提问太长：让它占上半屏，回答从半屏处开始
            return { node: answer, offset: pad + Math.round(usable / 2) };
          }
          return { node: request, offset: pad };
        };

        let tries = 0;
        const step = () => {
          tries += 1;
          const { node, offset } = anchor();
          if (!node.isConnected) return;
          const hostRect = host.getBoundingClientRect();
          const nodeTop = node.getBoundingClientRect().top;
          const delta = nodeTop - hostRect.top - offset;
          if (Math.abs(delta) <= 4) return;
          host.scrollTop = Math.max(0, host.scrollTop + delta);
          if (tries < 8) setTimeout(step, 150);
        };
        // 先给宿主一拍把「跟随底部」关掉，再开始滚
        setTimeout(step, 30);
      };

      /** 宿主的「加载更早」按钮：按文案找，不依赖它哈希过的类名。 */
      const findLoadOlder = () => {
        const labels = ['加载更早', 'Load earlier'];
        const buttons = document.querySelectorAll('button');
        for (const b of buttons) {
          const text = (b.textContent || '').trim();
          if (labels.includes(text) && !b.disabled) return b;
        }
        return null;
      };

      /**
       * 点一次「加载更早」，等它真正加载完（按钮重新可点）再回调。
       *
       * 为什么不能只 sleep：加载期间宿主会锁住位置保持，这期间任何滚动都会被它覆盖。
       * 必须等它把这一页装完，再去找元素、再去滚。
       */
      const clickLoadOlderThenWait = (cb) => {
        const btn = findLoadOlder();
        if (btn === null) {
          cb();
          return;
        }
        btn.click();
        let waited = 0;
        const tick = () => {
          waited += 200;
          const alive = btn.isConnected;
          const enabledAgain = alive && !btn.disabled;      // 这一页装完了
          const hasMore = findLoadOlder() !== null;         // 现在又能点了
          // 注意：加载中按钮会变成「加载中」且 disabled，findLoadOlder 会返回 null。
          // 千万不能把这个当成「没有更早的历史」，否则会提前放弃、连跳转都不做。
          if (enabledAgain || hasMore || waited >= 10000) {
            cb();
            return;
          }
          if (!alive && !hasMore) {                         // 按钮真的从 DOM 消失了 = 没有更早
            cb();
            return;
          }
          setTimeout(tick, 200);
        };
        setTimeout(tick, 200);
      };

      const loadOlderUntil = (turn, done, rounds) => {
        const el = turnElement(turn);
        if (el !== null) {
          done(el);
          return;
        }
        if (rounds <= 0) {
          done(null);
          return;
        }
        clickLoadOlderThenWait(() => loadOlderUntil(turn, done, rounds - 1));
      };

      /**
       * 把「点击这里加载更早的对话」这类临时文字恢复成原摘要。
       *
       * 之前只有再点同一条才会变回去，点了别的地方文字就一直留着。
       * 现在任何一次点在其他地方都会复位。
       */
      const resetConfirm = (exceptTurn) => {
        const rows = listEl.querySelectorAll('.' + PKG + '-item[data-confirm="1"]');
        for (const row of rows) {
          const turn = row.getAttribute('data-turn');
          if (exceptTurn !== undefined && turn === exceptTurn) continue;
          row.removeAttribute('data-confirm');
          const sum = row.querySelector('.' + PKG + '-sum');
          const pin = pins.find((p) => p.turn === turn);
          if (sum !== null && pin !== undefined) sum.textContent = pin.sum;
        }
      };

      // 点到别处就复位；点回同一条则交给它自己的两段式逻辑
      const onDocumentClick = (event) => {
        const inside = event.target.closest
          ? event.target.closest('.' + PKG + '-item[data-confirm="1"]')
          : null;
        if (inside !== null) return;
        resetConfirm();
      };
      document.addEventListener('click', onDocumentClick, true);
      own(() => document.removeEventListener('click', onDocumentClick, true));

      const onItemClick = (pin, sumEl, item) => {
        resetConfirm(pin.turn);
        const el = turnElement(pin.turn);
        if (el !== null) {
          pin.loaded = true;
          jumpTo(el, pin.turn);
          return;
        }
        /* 那一轮不在 DOM 里：第一次点只把文字换成提示 */
        if (item.getAttribute('data-confirm') !== '1') {
          pin.loaded = false;
          item.setAttribute('data-unloaded', '1');
          item.setAttribute('data-confirm', '1');
          sumEl.textContent = '点击这里加载更早的对话';
          return;
        }
        /* 第二次点才开始加载 */
        item.removeAttribute('data-confirm');
        item.setAttribute('data-loading', '1');
        sumEl.textContent = '正在加载更早的对话…';
        loadOlderUntil(pin.turn, (found) => {
          item.removeAttribute('data-loading');
          if (found === null) {
            sumEl.textContent = '没找到这一轮，可能已经被截断';
            setTimeout(() => {
              sumEl.textContent = pin.sum;
              render();
            }, 2000);
            return;
          }
          pin.loaded = true;
          persist();
          render();
          jumpTo(found, pin.turn);
        }, 8);
      };

      /* --- 钉选按钮注入 --- */
      const injectButtons = () => {
        const nodes = document.querySelectorAll(TURN_SEL);
        // 同一轮可能被拆成好几个 response 片段（工具调用前后各一段），
        // 只给文档顺序里的第一段加按钮，否则钉一轮会满天都是图钉。
        const seen = new Set();
        for (const el of nodes) {
          if (el.closest('[hidden]') !== null) continue;
          const turn = el.getAttribute('data-chat-turn');
          if (turn === null) continue;
          if (seen.has(turn)) continue;
          seen.add(turn);
          if (el.querySelector('.' + PKG + '-btn') !== null) continue;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = PKG + '-btn';
          btn.innerHTML = PIN_SVG;
          btn.title = '钉选这一轮';
          btn.setAttribute(MARK, turn);
          btn.setAttribute('data-pinned', pins.some((p) => p.turn === turn) ? '1' : '0');
          if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePin(turn, el);
          });
          el.appendChild(btn);
        }
        refreshRowStates();
      };

      /**
       * 只刷新列表条目的灰/不灰，不重建整张列表。
       *
       * 为什么要单独做：列表在插件启动时就渲染了，那时聊天区可能还是空的，
       * 于是所有条目都被判成「未加载」而变灰。聊天区后来渲染出来时必须跟着更新，
       * 否则已经加载的也一直是灰的（这是实测反馈的 bug）。
       */
      function refreshRowStates() {
        if (pins.length === 0 || root.hidden) return;
        for (const pin of pins) {
          const present = turnElement(pin.turn) !== null;
          pin.loaded = present;
          const row = listEl.querySelector('.' + PKG + '-item[data-turn="' + pin.turn + '"]');
          if (row !== null) row.setAttribute('data-unloaded', present ? '0' : '1');
        }
      }

      const togglePin = (turn, el) => {
        const i = pins.findIndex((p) => p.turn === turn);
        if (i >= 0) {
          pins.splice(i, 1);
          markButton(turn, false);
        } else {
          if (pins.length >= MAX_PINS) {
            notice('最多 ' + MAX_PINS + ' 条，先删一条再钉');
            return;
          }
          pins.push({ turn, sum: summarize(el), time: hhmm(), loaded: true });
          markButton(turn, true);
          open = true;
        }
        persist();
        render();
      };

      /**
       * 会话变了就换一套钉选。
       *
       * 为什么要定时查：宿主切对话时不一定先改 DOM，纯靠 MutationObserver 会漏。
       * 这里只读一个快照属性做比较，开销可以忽略。
       */
      const syncSession = () => {
        const seen = readSessionId(context);
        if (seen.key === sessionKey) {
          sessionFrom = seen.from;
          return false;
        }

        // DOM 指纹会随「加载更早」「新消息」变化，不能一有变化就当成换会话。
        // 判据：只有当前这些钉子**全部不在页面上**时才算真的换了会话。
        // 换会话时旧对话的轮次自然都不在了；翻页/新消息时钉过的轮次还在。
        sessionFrom = seen.from;
        if (seen.from === 'dom') {
          const anyPresent = pins.some((p) => turnElement(p.turn) !== null);
          if (anyPresent) return false;
        }

        sessionKey = seen.key;
        pins = readJson(pinsKey(), []);
        if (!Array.isArray(pins)) pins = [];
        document.querySelectorAll('.' + PKG + '-btn').forEach((b) => {
          const turn = b.getAttribute(MARK);
          b.setAttribute('data-pinned', pins.some((p) => p.turn === turn) ? '1' : '0');
        });
        render();
        return true;
      };
      // 诊断用：在控制台执行 dshTurnPinsWhoAmI() 就能看到插件认定的会话身份
      window.dshTurnPinsWhoAmI = () => ({
        会话键: sessionKey,
        来源: sessionFrom,
        钉选条数: pins.length,
        存储键: pinsKey(),
      });

      /**
       * 订阅宿主的「当前会话」存储，换会话立刻响应。
       *
       * 500ms 轮询只是兜底：实测宿主把当前会话放在 sidebarRight.mounted 这个快照存储里，
       * 它支持 subscribe。订阅到就直接同步，不用等下一次轮询。
       */
      (function watchSessionStore() {
        const stores = [];
        try {
          const sessions = context && context.get ? context.get('sessions') : null;
          if (sessions && sessions.list && typeof sessions.list.subscribe === 'function') stores.push(sessions.list);
        } catch { /* 服务不可用 */ }
        try {
          const sidebar = context && context.get ? context.get('sidebarRight') : null;
          if (sidebar && sidebar.mounted && typeof sidebar.mounted.subscribe === 'function') stores.push(sidebar.mounted);
        } catch { /* 同上 */ }

        for (const store of stores) {
          try {
            const stop = store.subscribe(() => {
              try {
                syncSession();
              } catch (error) {
                console.error('[' + PKG + '] 订阅回调里同步会话失败', error);
              }
            });
            if (typeof stop === 'function') own(stop);
          } catch (error) {
            console.error('[' + PKG + '] 订阅会话存储失败', error);
          }
        }
      })();

      const sessionTimer = setInterval(() => {
        try {
          syncSession();
        } catch (error) {
          console.error('[' + PKG + '] 会话同步失败', error);
        }
      }, 500);
      own(() => clearInterval(sessionTimer));

      /* --- 观察聊天流变化（分页、流式输出都会重建节点） --- */
      let scheduled = false;
      const observer = new MutationObserver(() => {
        // 灰态刷新很便宜，同步做：列表条目的灰/不灰必须跟 DOM 改动同一拍更新，
        // 否则「聊天区后挂载」时会一直显示成未加载。
        try {
          syncSession();
          if (ensureMounted()) {
            ensureScrollWatch();
            refreshRowStates();
            // 有钉选但浮层还是隐藏的（启动时会话视图还没出来，或刚从别的页面回来），补一次渲染。
            if (pins.length > 0 && root.hidden) render();
          } else {
            root.hidden = true;
          }
        } catch (error) {
          console.error('[' + PKG + '] 刷新条目状态失败', error);
        }
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
          scheduled = false;
          try {
            injectButtons();
          } catch (error) {
            console.error('[' + PKG + '] 注入钉选按钮失败', error);
          }
        });
      });
      observer.observe(document.body, { childList: true, subtree: true });
      own(() => observer.disconnect());

      /* --- 面板交互 --- */
      const onCollapse = (e) => {
        e.stopPropagation();
        if (animating) return;
        animating = true;
        animateCollapse(() => {
          open = false;
          animating = false;
          render();
        });
      };
      panel.querySelector('[data-collapse]').addEventListener('click', onCollapse);
      own(() => {
        panel.querySelector('[data-collapse]').removeEventListener('click', onCollapse);
      });

      draggable(ball, () => {
        if (animating) return;
        animating = true;
        prepareExpandStart();
        animateExpand(() => {
          open = true;
          animating = false;
          render();
        });
      });
      draggable(headEl, null);

      const onResize = () => applyPos();
      window.addEventListener('resize', onResize);
      own(() => window.removeEventListener('resize', onResize));

      /* --- 启动 --- */
      injectButtons();
      render();
      ensureScrollWatch();
      updateCurrentTurn();
      showFirstRunHint();

      return () => {
        if (watchedHost !== null) watchedHost.removeEventListener('scroll', onChatScroll);
        if (scrollTimer !== null) clearTimeout(scrollTimer);
        if (noticeTimer !== null) clearTimeout(noticeTimer);
        while (disposers.length > 0) {
          const dispose = disposers.pop();
          try {
            dispose();
          } catch (error) {
            console.error('[' + PKG + '] 清理失败', error);
          }
        }
      };
    }

    return { inject: [], apply };
  },
});
