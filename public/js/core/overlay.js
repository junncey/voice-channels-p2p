/*
弹层的键盘与读屏可达性（specs/ui-design-system.md 的「键盘与读屏」）。

各页的模态此前只靠按钮与点击遮罩关闭：Esc 无效、Tab 会跑到弹层
背后的页面上、关闭后焦点丢在 body。这里提供一对开关助手与一个
文档级的键盘处理器；关闭动作由调用方登记——它掌握自己的收尾逻辑。
*/

const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** overlay -> { trigger, onClose }：只管理经 openOverlay 打开的弹层 */
const opened = new Map();

/** 视觉最上层的已登记弹层（登记顺序的最后一个仍可见者）。 */
function topOverlay() {
    let top = null;
    for (const overlay of opened.keys()) {
        if (overlay.ownerDocument === document && !overlay.classList.contains('hidden')) top = overlay;
    }
    return top;
}

/** 弹层内可聚焦的控件（跳过被 hidden 类藏起的分支）。 */
function focusableIn(overlay) {
    return [...overlay.querySelectorAll(FOCUSABLE)].filter(
        (node) => !node.closest('.hidden') && node.getAttribute('aria-hidden') !== 'true'
    );
}

/**
 * 打开弹层：记住触发它的元素，显示，把焦点移进去。
 * 已打开的弹层再次打开（如面板内「刷新」）不重复移焦点。
 * @param {HTMLElement} overlay 弹层容器（带 hidden 类的那个元素）
 * @param {object} [options]
 * @param {HTMLElement|null} [options.focus] 打开后聚焦的元素（缺省为弹层内第一个可聚焦控件）
 * @param {HTMLElement|null} [options.trigger] 关闭后焦点归还的元素（缺省取打开瞬间的
 *   活动元素；经文件选择器等非焦点路径打开时调用方应显式给出）
 * @param {Function|null} [options.onClose] Esc 时的关闭动作
 */
export function openOverlay(overlay, { focus = null, trigger = null, onClose = null } = {}) {
    if (!overlay) return;
    const shown = !overlay.classList.contains('hidden');
    const active = document.activeElement;
    const fromFocus =
        active && active !== document.body && !overlay.contains(active) ? active : opened.get(overlay)?.trigger;
    const entry = opened.get(overlay);
    opened.set(overlay, { trigger: trigger || fromFocus || null, onClose: onClose || entry?.onClose || null });
    overlay.classList.remove('hidden');
    if (shown) return;
    (focus || focusableIn(overlay)[0] || overlay).focus?.();
}

/** 关闭弹层：隐藏，并把焦点归还打开它的元素（它还在文档里的话）。 */
export function closeOverlay(overlay) {
    if (!overlay) return;
    overlay.classList.add('hidden');
    const { trigger } = opened.get(overlay) || {};
    opened.delete(overlay);
    if (trigger && trigger.isConnected) trigger.focus?.();
}

/** Tab / Shift+Tab 在弹层内循环。 */
function trapTab(overlay, event) {
    const nodes = focusableIn(overlay);
    if (!nodes.length) {
        event.preventDefault();
        return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (!overlay.contains(active)) {
        event.preventDefault();
        first.focus();
        return;
    }
    const leavingForward = !event.shiftKey && active === last;
    const leavingBackward = event.shiftKey && active === first;
    if (leavingForward || leavingBackward) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
    }
}

/**
 * 挂文档级的 Esc / Tab 处理器（每个文档装配一次）。弹层内部的叶子弹层
 * （下拉、表情面板）的处理器先注册、并阻止冒泡——Esc 只关最上面的一层。
 */
export function bindOverlayKeys() {
    if (bindOverlayKeys.boundTo === document) return;
    bindOverlayKeys.boundTo = document;
    document.addEventListener('keydown', (event) => {
        const overlay = topOverlay();
        if (!overlay) return;
        if (event.key === 'Escape') {
            const close = opened.get(overlay)?.onClose;
            if (!close) return;
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'Tab') {
            trapTab(overlay, event);
        }
    });
}
