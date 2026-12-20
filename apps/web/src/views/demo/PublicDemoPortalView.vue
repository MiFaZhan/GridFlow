<template>
  <div class="demo-portal-root">
    <!-- Top Bar -->
    <header class="topbar">
      <div class="wrap topbar-inner">
        <a href="#top" class="brand">
          <img :src="gridflowLogo" alt="GridFlow Logo" />
          <span class="brand-wordmark">GridFlow · 格流</span>
          <span class="brand-slash">/</span>
          <span class="brand-context">产品演示门户</span>
        </a>

        <div class="topbar-right">
          <a href="#company" class="top-link">关于公司</a>
          <a
            v-if="company.brochureUrl"
            :href="company.brochureUrl"
            target="_blank"
            rel="noopener"
            class="top-link"
          >
            产品画册 PDF
          </a>

          <template v-if="unlocked">
            <button
              type="button"
              class="privacy-switch"
              :class="{ active: projectionMode }"
              role="switch"
              :aria-checked="projectionMode"
              @click="toggleProjection"
            >
              <span class="switch-track"><span class="switch-thumb" /></span>
              <span>投屏脱敏</span>
            </button>
            <button type="button" class="top-link" @click="handleLock">锁定账号</button>
          </template>
          <button v-else type="button" class="top-action-btn" @click="openUnlockModal">
            解锁查看账号
          </button>
        </div>
      </div>
    </header>

    <!-- Masthead -->
    <section id="top" class="masthead">
      <div class="wrap masthead-row">
        <div>
          <div class="masthead-kicker">GRIDFLOW · LIVE DEMO DIRECTORY</div>
          <h1 class="masthead-title">
            {{ products.length > 2 ? '全线产品演示入口' : '双线产品演示入口' }}
          </h1>
        </div>
        <div class="masthead-meta">
          <span class="live-indicator">
            <span class="live-dot" :class="{ warn: !allHealthy }" />
            {{ healthSummaryText }}
          </span>
          <span class="tabular">支持 PC 端 · 管理大屏 · 微信小程序</span>
        </div>
      </div>
    </section>

    <!-- Dual Porcelain White × Cloud Mist Architectural Diptych -->
    <main class="diptych-section" style="flex: 1">
      <div class="wrap">
        <div v-if="loading" class="portal-state-msg">正在加载演示环境配置…</div>

        <div v-else-if="loadError" class="portal-state-msg is-error">{{ loadError }}</div>

        <div v-else-if="products.length === 0" class="portal-state-msg">
          暂未配置启用的产品演示环境，请联系管理员在工作台配置。
        </div>

        <div v-else class="diptych-frame" :class="{ 'is-single': products.length === 1 }">
          <article
            v-for="(prod, pIdx) in products"
            :key="prod.code"
            class="panel"
            :class="[
              prod.theme === 'tint' ? 'panel-tint' : 'panel-light',
              { 'has-top-border': pIdx >= 2 }
            ]"
          >
            <div class="panel-index-row">
              <span class="panel-index">{{ prod.indexLabel || `0${pIdx + 1}` }}</span>
              <span class="panel-audience">{{ prod.audience }}</span>
            </div>

            <h2 class="panel-title">{{ prod.productName }}</h2>
            <p class="panel-thesis">{{ prod.thesis }}</p>

            <!-- 3-Column Hairline Value Strip -->
            <div v-if="prod.valuePoints.length > 0" class="value-strip">
              <div v-for="(vp, idx) in prod.valuePoints" :key="idx" class="value-cell">
                <div class="value-head">{{ vp.head }}</div>
                <div class="value-sub">{{ vp.sub }}</div>
              </div>
            </div>

            <!-- PC Access Specification Sheet -->
            <div class="access-section">
              <div class="section-micro-label">
                <span>PC WEB ACCESS · 电脑端演示</span>
                <span
                  class="env-ping"
                  :title="prod.health ? `最近探测：${formatTime(prod.health.checkedAt)}` : '待探测'"
                >
                  <span
                    class="env-ping-dot"
                    :class="!prod.health ? 'pending' : prod.health.isHealthy ? '' : 'down'"
                  />
                  <template v-if="prod.health">
                    {{ prod.health.isHealthy ? `在线 · ${prod.health.latencyMs}ms` : '访问异常' }}
                  </template>
                  <template v-else>监测中</template>
                </span>
              </div>

              <div class="launch-row">
                <div class="url-display">
                  <span class="url-host">{{ stripProtocol(prod.pcUrl) }}</span>
                  <button
                    type="button"
                    class="url-copy-btn"
                    @click="copyText(prod.pcUrl, `已复制 ${prod.productName} 地址`)"
                  >
                    复制
                  </button>
                </div>
                <a class="cta-primary" :href="prod.pcEntryUrl" target="_blank" rel="noopener">
                  {{ getLaunchLabel(prod) }}
                </a>
              </div>

              <div v-if="prod.subLinks.length > 0" class="sublinks-row">
                <span class="sublinks-prefix">子入口</span>
                <a
                  v-for="(link, idx) in prod.subLinks"
                  :key="idx"
                  class="sublink-item"
                  :href="link.url"
                  target="_blank"
                  rel="noopener"
                >
                  {{ link.label }} ↗
                </a>
              </div>

              <!-- Tenant row (always visible) -->
              <div class="spec-row">
                <span class="spec-key">租户</span>
                <span class="spec-val">{{ prod.tenantName || '—' }}</span>
                <div class="spec-actions">
                  <button
                    v-if="prod.tenantName"
                    type="button"
                    class="text-action"
                    @click="copyText(prod.tenantName, '已复制租户名')"
                  >
                    复制
                  </button>
                </div>
              </div>

              <!-- Credentials Area: Locked vs Projection Mode vs Unlocked -->
              <template v-if="!unlocked">
                <div class="lock-bar">
                  <div>
                    <div class="lock-bar-title">演示账号与密码受口令保护</div>
                    <div class="lock-bar-sub">内部人员输入口令一次解锁，7 天免重复输入</div>
                  </div>
                  <button type="button" class="unlock-inline-btn" @click="openUnlockModal">
                    输入口令解锁
                  </button>
                </div>
              </template>

              <template v-else-if="projectionMode">
                <div class="projection-placeholder">已开启投屏脱敏，登录账号与密码已隐藏</div>
              </template>

              <template v-else>
                <div class="spec-row">
                  <span class="spec-key">账号</span>
                  <span class="spec-val" :class="{ muted: !prod.demoUsername }">
                    {{ prod.demoUsername || '尚未在后台配置演示账号' }}
                  </span>
                  <div class="spec-actions">
                    <button
                      v-if="prod.demoUsername"
                      type="button"
                      class="text-action"
                      @click="copyText(prod.demoUsername, '已复制演示账号')"
                    >
                      复制
                    </button>
                  </div>
                </div>

                <div class="spec-row">
                  <span class="spec-key">密码</span>
                  <span class="spec-val" :class="{ muted: !prod.demoPassword }">
                    <template v-if="!prod.demoPassword">尚未在后台配置演示密码</template>
                    <template v-else>{{
                      revealedPass[prod.code] ? prod.demoPassword : '••••••••'
                    }}</template>
                  </span>
                  <div v-if="prod.demoPassword" class="spec-actions">
                    <button
                      type="button"
                      class="text-action subtle"
                      @click="toggleReveal(prod.code)"
                    >
                      {{ revealedPass[prod.code] ? '隐藏' : '显示' }}
                    </button>
                    <button
                      type="button"
                      class="text-action"
                      @click="copyText(prod.demoPassword, '已复制演示密码')"
                    >
                      复制
                    </button>
                  </div>
                </div>
              </template>
            </div>

            <!-- Mini-Program Bottom Strip -->
            <div class="miniapp-row">
              <div class="miniapp-left">
                <button
                  type="button"
                  class="qr-box"
                  :aria-label="`放大${prod.miniappName}码`"
                  @click="activeQrProduct = prod"
                >
                  <img v-if="prod.miniappQrUrl" :src="prod.miniappQrUrl" :alt="prod.miniappName" />
                  <QrPlaceholder
                    v-else
                    :size="60"
                    :tag="prod.code.slice(0, 4).toUpperCase() || 'DEMO'"
                  />
                </button>
                <div>
                  <div class="miniapp-title">{{ prod.miniappName || '配套微信小程序' }}</div>
                  <p class="miniapp-desc">{{ prod.miniappDesc }}</p>
                </div>
              </div>
              <button type="button" class="qr-enlarge-btn" @click="activeQrProduct = prod">
                放大扫码
              </button>
            </div>
          </article>
        </div>
      </div>
    </main>

    <!-- Swiss Monochrome Company Profile Band -->
    <section v-if="company.name" id="company" class="company-band">
      <div class="wrap company-grid">
        <div>
          <div class="company-eyebrow">ABOUT US</div>
          <h2 class="company-name">{{ company.name }}</h2>
          <p class="company-bio">{{ company.bio }}</p>
          <div v-if="company.qualifications.length > 0" class="company-quals">
            <template v-for="(q, idx) in company.qualifications" :key="idx">
              <span v-if="idx > 0">·</span>{{ q }}
            </template>
          </div>
        </div>

        <div>
          <div v-if="company.metrics.length > 0" class="metrics-row tabular">
            <div v-for="(m, idx) in company.metrics" :key="idx" class="m-col">
              <div class="m-num">
                {{ m.value }}<sup v-if="m.suffix">{{ m.suffix }}</sup>
              </div>
              <div class="m-label">{{ m.label }}</div>
            </div>
          </div>
          <div v-if="company.clients" class="clients-note">
            <strong>代表客户：</strong>{{ company.clients }}
          </div>
        </div>
      </div>
    </section>

    <!-- Minimal Colophon Footer -->
    <footer class="colophon">
      <div class="wrap colophon-inner">
        <div class="colophon-group">
          <span>© 2026 {{ company.name || 'GridFlow · 格流' }}</span>
          <span v-if="company.address">{{ company.address }}</span>
          <span v-if="company.hotline" class="tabular">
            咨询热线：<a
              href="javascript:void(0)"
              @click="copyText(company.hotline, '已复制咨询电话')"
              >{{ company.hotline }}</a
            >
          </span>
        </div>
        <div class="colophon-group">
          <a v-if="company.brochureUrl" :href="company.brochureUrl" target="_blank" rel="noopener">
            产品画册 (PDF) ↗
          </a>
          <a v-if="company.helpUrl" :href="company.helpUrl" target="_blank" rel="noopener">
            在线帮助中心 ↗
          </a>
          <RouterLink to="/demo-portal">管理配置</RouterLink>
        </div>
      </div>
    </footer>

    <!-- Unlock Access Code Modal -->
    <div
      v-if="showUnlockModal"
      class="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unlockTitle"
      @click.self="showUnlockModal = false"
    >
      <div class="modal-panel">
        <button type="button" class="modal-x" aria-label="关闭" @click="showUnlockModal = false">
          ✕
        </button>
        <div class="modal-kicker">INTERNAL ACCESS · 内部口令解锁</div>
        <h3 id="unlockTitle" class="modal-title">查看演示账号与密码</h3>
        <p class="modal-desc">验证通过后将记住 7 天登录态，期间无需重复输入。</p>

        <form @submit.prevent="submitUnlock">
          <input
            ref="unlockInputRef"
            v-model="unlockCode"
            type="password"
            class="field-input"
            placeholder="请输入内部访问口令"
            autocomplete="off"
          />
          <p v-if="unlockError" class="error-msg">{{ unlockError }}</p>
          <div class="modal-btn-row">
            <button type="submit" class="btn-solid" style="flex: 1" :disabled="unlockSubmitting">
              {{ unlockSubmitting ? '验证中…' : '确认解锁' }}
            </button>
            <button type="button" class="btn-outline" @click="showUnlockModal = false">取消</button>
          </div>
        </form>
      </div>
    </div>

    <!-- Enlarged QR Modal -->
    <div
      v-if="activeQrProduct"
      class="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qrDialogTitle"
      @click.self="activeQrProduct = null"
    >
      <div class="modal-panel" style="text-align: center">
        <button type="button" class="modal-x" aria-label="关闭" @click="activeQrProduct = null">
          ✕
        </button>
        <div class="modal-kicker">{{ activeQrProduct.indexLabel }} · MINI PROGRAM</div>
        <h3 id="qrDialogTitle" class="modal-title">{{ activeQrProduct.miniappName }}</h3>
        <div class="modal-qr-stage">
          <img
            v-if="activeQrProduct.miniappQrUrl"
            :src="activeQrProduct.miniappQrUrl"
            :alt="activeQrProduct.miniappName"
          />
          <QrPlaceholder
            v-else
            :size="180"
            :tag="
              activeQrProduct.code === 'hospital'
                ? '医端'
                : activeQrProduct.code === 'erp'
                  ? 'ERP'
                  : '演示'
            "
          />
        </div>
        <p class="modal-qr-desc">
          {{ activeQrProduct.miniappDesc }}
          <template v-if="!activeQrProduct.miniappQrUrl">
            <br /><span class="modal-qr-hint"
              >（当前为示意占位码，可在「管理配置」上传真实微信小程序码图片）</span
            >
          </template>
        </p>
      </div>
    </div>

    <!-- Toast -->
    <div v-if="toastMsg" class="portal-toast" role="status">{{ toastMsg }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import type { DemoCompanyProfileDTO, PublicDemoProductDTO } from '@proj-manager/shared'
import { publicDemoPortalApi } from '@/api/demo-portal'
import gridflowLogo from '@/assets/gridflow-logo.svg'
import QrPlaceholder from './QrPlaceholder.vue'

const loading = ref(true)
const loadError = ref('')
const unlocked = ref(false)
const projectionMode = ref(false)
const products = ref<PublicDemoProductDTO[]>([])
const company = ref<DemoCompanyProfileDTO>({
  name: '',
  bio: '',
  qualifications: [],
  metrics: [],
  clients: '',
  address: '',
  hotline: '',
  helpUrl: '',
  brochureUrl: ''
})

const revealedPass = reactive<Record<string, boolean>>({})
const activeQrProduct = ref<PublicDemoProductDTO | null>(null)

const showUnlockModal = ref(false)
const unlockCode = ref('')
const unlockError = ref('')
const unlockSubmitting = ref(false)
const unlockInputRef = ref<HTMLInputElement | null>(null)

const toastMsg = ref('')
let toastTimer: number | null = null
let robotsMetaEl: HTMLMetaElement | null = null

function showToast(msg: string) {
  toastMsg.value = msg
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastMsg.value = ''
  }, 2200)
}

const allHealthy = computed(() => {
  if (!products.value.length) return true
  return products.value.every((p) => !p.health || p.health.isHealthy)
})

const healthSummaryText = computed(() => {
  const checked = products.value.filter((p) => p.health)
  if (!checked.length) return products.value.length > 2 ? '产品演示环境就绪' : '双线演示环境就绪'
  const unhealthy = checked.filter((p) => !p.health?.isHealthy)
  if (unhealthy.length === 0) {
    return products.value.length === 2 ? '两套演示环境在线' : `${products.value.length} 套演示环境在线`
  }
  return `${unhealthy.map((p) => p.productName).join('、')} 访问异常`
})

function getLaunchLabel(_prod: PublicDemoProductDTO) {
  return '进入演示系统 ↗'
}

function stripProtocol(url: string) {
  return url.replace(/^https?:\/\//, '')
}

function formatTime(iso: string) {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return iso
  }
}

function toggleReveal(code: string) {
  revealedPass[code] = !revealedPass[code]
}

function toggleProjection() {
  projectionMode.value = !projectionMode.value
  showToast(projectionMode.value ? '已开启投屏脱敏，账号密码已隐藏' : '已恢复显示演示账号与密码')
}

async function copyText(text: string, msg: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
    } else {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    showToast(msg)
  } catch {
    showToast('复制失败，请手动复制')
  }
}

async function fetchPortal() {
  loading.value = true
  loadError.value = ''
  try {
    const res = await publicDemoPortalApi.getPortal()
    unlocked.value = res.unlocked
    products.value = res.products
    company.value = res.company
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '加载门户数据失败'
  } finally {
    loading.value = false
  }
}

async function openUnlockModal() {
  unlockCode.value = ''
  unlockError.value = ''
  showUnlockModal.value = true
  await nextTick()
  unlockInputRef.value?.focus()
}

async function submitUnlock() {
  unlockError.value = ''
  if (!unlockCode.value.trim()) {
    unlockError.value = '请输入内部访问口令'
    return
  }
  unlockSubmitting.value = true
  try {
    await publicDemoPortalApi.unlock(unlockCode.value.trim())
    showUnlockModal.value = false
    await fetchPortal()
    showToast('解锁成功，7 天内免重复输入')
  } catch (err) {
    unlockError.value = err instanceof Error ? err.message : '解锁失败'
  } finally {
    unlockSubmitting.value = false
  }
}

async function handleLock() {
  await publicDemoPortalApi.lock()
  unlocked.value = false
  projectionMode.value = false
  Object.keys(revealedPass).forEach((k) => {
    revealedPass[k] = false
  })
  await fetchPortal()
  showToast('已锁定演示账号')
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    showUnlockModal.value = false
    activeQrProduct.value = null
  }
}

onMounted(() => {
  document.title = 'GridFlow · 产品演示门户'
  robotsMetaEl = document.createElement('meta')
  robotsMetaEl.name = 'robots'
  robotsMetaEl.content = 'noindex, nofollow'
  document.head.appendChild(robotsMetaEl)

  void fetchPortal()
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
  if (toastTimer) window.clearTimeout(toastTimer)
  if (robotsMetaEl?.parentNode) {
    robotsMetaEl.parentNode.removeChild(robotsMetaEl)
  }
})
</script>

<style scoped>
/* ==========================================================================
   GRIDFLOW EDITORIAL ARCHITECTURE · Porcelain White × Cloud Mist Swiss Grid
   Scoped strictly to .demo-portal-root so it never leaks into ProjManager UI
   ========================================================================== */
.demo-portal-root {
  --cobalt: #1c499e;
  --cobalt-hover: #143678;
  --cobalt-deep: #142b59;
  --cobalt-deep-hover: #0e2044;

  --paper: #ffffff;
  --paper-tint: #f8fafd;
  --paper-muted: #f4f6fa;
  --ink: #0b1220;
  --ink-secondary: #4b5565;
  --ink-tertiary: #8490a3;
  --hairline: #e5e8ee;
  --hairline-strong: #cfd6e2;

  --ok: #16a34a;
  --warn: #d97706;
  --danger: #dc2626;

  --portal-sans: 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', -apple-system,
    BlinkMacSystemFont, 'Microsoft YaHei', sans-serif;
  --portal-mono: 'SF Mono', 'JetBrains Mono', ui-monospace, Menlo, Monaco, Consolas, monospace;
  --max-w: 1280px;
  --ease: cubic-bezier(0.16, 1, 0.3, 1);

  min-height: 100vh;
  display: flex;
  flex-direction: column;
  font-family: var(--portal-sans);
  color: var(--ink);
  background: var(--paper);
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}

.demo-portal-root *,
.demo-portal-root *::before,
.demo-portal-root *::after {
  box-sizing: border-box;
}

.demo-portal-root h1,
.demo-portal-root h2,
.demo-portal-root h3,
.demo-portal-root p {
  margin: 0;
}

.demo-portal-root a {
  color: inherit;
  text-decoration: none;
}

.demo-portal-root button {
  font-family: inherit;
  cursor: pointer;
  border: none;
  background: none;
  color: inherit;
  padding: 0;
}

.demo-portal-root input {
  font-family: inherit;
}

.tabular {
  font-variant-numeric: tabular-nums;
}

.wrap {
  width: 100%;
  max-width: var(--max-w);
  margin: 0 auto;
  padding: 0 40px;
}

.portal-state-msg {
  padding: 80px 0;
  text-align: center;
  color: var(--ink-tertiary);
  font-size: 13.5px;
}

.portal-state-msg.is-error {
  color: var(--danger);
}

/* Topbar */
.topbar {
  position: sticky;
  top: 0;
  z-index: 50;
  height: 60px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--hairline);
}

.topbar-inner {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.brand img {
  height: 24px;
  width: auto;
  display: block;
}

.brand-wordmark {
  font-size: 16px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: 0.04em;
}

.brand-slash {
  color: var(--hairline-strong);
  font-weight: 300;
  font-size: 15px;
}

.brand-context {
  font-size: 13px;
  color: var(--ink-secondary);
}

.topbar-right {
  display: flex;
  align-items: center;
  gap: 24px;
}

.top-link {
  font-size: 13px;
  color: var(--ink-secondary);
  transition: color 0.16s ease;
}

.top-link:hover {
  color: var(--ink);
}

.top-action-btn {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--cobalt);
  padding: 6px 12px !important;
  border: 1px solid var(--hairline-strong) !important;
  border-radius: 6px;
  transition: all 0.16s ease;
}

.top-action-btn:hover {
  border-color: var(--cobalt) !important;
  background: #f2f6fc;
}

.privacy-switch {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink-secondary);
  padding-left: 20px !important;
  border-left: 1px solid var(--hairline) !important;
  transition: color 0.16s ease;
}

.privacy-switch:hover {
  color: var(--ink);
}

.switch-track {
  width: 32px;
  height: 18px;
  border-radius: 99px;
  background: #dce2ec;
  position: relative;
  transition: background 0.2s var(--ease);
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(11, 18, 32, 0.2);
  transition: transform 0.2s var(--ease);
}

.privacy-switch.active {
  color: var(--ink);
}

.privacy-switch.active .switch-track {
  background: var(--ink);
}

.privacy-switch.active .switch-thumb {
  transform: translateX(14px);
}

/* Masthead */
.masthead {
  padding: 34px 0 28px;
  border-bottom: 1px solid var(--hairline);
}

.masthead-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
}

.masthead-kicker {
  font-family: var(--portal-mono);
  font-size: 11px;
  letter-spacing: 0.16em;
  color: var(--ink-tertiary);
  text-transform: uppercase;
  margin-bottom: 8px;
}

.masthead-title {
  font-size: clamp(1.65rem, 2.5vw, 2.25rem);
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.025em;
  line-height: 1.18;
}

.masthead-meta {
  display: flex;
  align-items: center;
  gap: 20px;
  font-size: 12.5px;
  color: var(--ink-secondary);
  padding-bottom: 4px;
}

.live-indicator {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--ink);
  font-weight: 500;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
}

.live-dot.warn {
  background: var(--warn);
}

/* Architectural Diptych */
.diptych-section {
  border-bottom: 1px solid var(--hairline);
}

.diptych-frame {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-left: 1px solid var(--hairline);
  border-right: 1px solid var(--hairline);
}

.diptych-frame.is-single {
  grid-template-columns: 1fr;
}

.panel {
  padding: 40px 44px 36px;
  display: flex;
  flex-direction: column;
}

.panel.has-top-border {
  border-top: 1px solid var(--hairline);
}

.panel-light {
  background: var(--paper);
  color: var(--ink);
  border-right: 1px solid var(--hairline);
}

.panel-tint {
  background: var(--paper-tint);
  color: var(--ink);
}

.diptych-frame.is-single .panel-light {
  border-right: none;
}

.panel-index-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}

.panel-index {
  font-family: var(--portal-mono);
  font-size: 11.5px;
  letter-spacing: 0.14em;
  color: var(--cobalt);
  font-weight: 600;
  text-transform: uppercase;
}

.panel-audience {
  font-size: 12px;
  color: var(--ink-tertiary);
}

.panel-title {
  font-size: 25px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
  margin-bottom: 8px !important;
}

.panel-thesis {
  font-size: 14px;
  color: var(--ink-secondary);
  line-height: 1.6;
  min-height: 22.4px;
  margin-bottom: 26px !important;
}

.value-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--hairline);
  border-bottom: 1px solid var(--hairline);
  margin-bottom: 30px;
}

.value-cell {
  padding: 15px 14px 15px 0;
}

.value-cell:not(:first-child) {
  padding-left: 16px;
  border-left: 1px solid var(--hairline);
}

.value-head {
  font-size: 13.5px;
  font-weight: 700;
  margin-bottom: 4px;
  letter-spacing: -0.01em;
}

.value-sub {
  font-size: 12px;
  color: var(--ink-secondary);
  line-height: 1.48;
}

.access-section {
  margin-bottom: 28px;
}

.section-micro-label {
  font-family: var(--portal-mono);
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ink-tertiary);
  margin-bottom: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.env-ping {
  font-family: var(--portal-mono);
  font-size: 11px;
  color: var(--ink-tertiary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.env-ping-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
}

.env-ping-dot.down {
  background: var(--danger);
}

.env-ping-dot.pending {
  background: var(--hairline-strong);
}

.launch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--hairline);
}

.url-display {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.url-host {
  font-family: var(--portal-mono);
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.url-copy-btn {
  font-size: 12px;
  color: var(--ink-tertiary);
  padding: 4px 8px !important;
  border-radius: 5px;
  transition:
    color 0.15s ease,
    background 0.15s ease;
  flex-shrink: 0;
}

.url-copy-btn:hover {
  color: var(--ink);
  background: var(--paper-muted);
}

.panel-tint .url-copy-btn:hover {
  background: #e9eef7;
}

.cta-primary {
  height: 40px;
  padding: 0 20px;
  border-radius: 6px;
  font-size: 13.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
  flex-shrink: 0;
  transition:
    background 0.18s ease,
    transform 0.18s var(--ease);
}

.panel-light .cta-primary {
  background: var(--cobalt);
  color: #ffffff;
}

.panel-light .cta-primary:hover {
  background: var(--cobalt-hover);
  transform: translateY(-1px);
}

.panel-tint .cta-primary {
  background: var(--cobalt-deep);
  color: #ffffff;
}

.panel-tint .cta-primary:hover {
  background: var(--cobalt-deep-hover);
  transform: translateY(-1px);
}

.sublinks-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 18px;
  padding: 12px 0;
  border-bottom: 1px solid var(--hairline);
  font-size: 12.5px;
}

.sublinks-prefix {
  color: var(--ink-tertiary);
  font-size: 12px;
}

.sublink-item {
  color: var(--ink-secondary);
  font-weight: 500;
  transition: color 0.15s ease;
}

.sublink-item:hover {
  color: var(--cobalt);
}

.spec-row {
  display: grid;
  grid-template-columns: 56px 1fr auto;
  align-items: center;
  gap: 12px;
  height: 44px;
  border-bottom: 1px solid var(--hairline);
  font-size: 13px;
}

.spec-key {
  font-size: 12px;
  color: var(--ink-tertiary);
  font-weight: 500;
}

.spec-val {
  font-family: var(--portal-mono);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.spec-val.muted {
  font-family: var(--portal-sans);
  color: var(--ink-secondary);
  font-size: 12.5px;
}

.spec-actions {
  display: flex;
  align-items: center;
  gap: 14px;
}

.text-action {
  font-size: 12px;
  font-weight: 500;
  color: var(--cobalt);
  transition: opacity 0.15s ease;
}

.text-action:hover {
  opacity: 0.7;
}

.text-action.subtle {
  color: var(--ink-tertiary);
}

.text-action.subtle:hover {
  color: var(--ink);
  opacity: 1;
}

.lock-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 88px;
  border-bottom: 1px solid var(--hairline);
  font-size: 13px;
  color: var(--ink-secondary);
}

.lock-bar-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 2px;
}

.lock-bar-sub {
  font-size: 12px;
  color: var(--ink-tertiary);
}

.unlock-inline-btn {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--cobalt);
  background: var(--paper) !important;
  border: 1px solid var(--hairline-strong) !important;
  padding: 7px 14px !important;
  border-radius: 6px;
  white-space: nowrap;
  transition: all 0.16s ease;
}

.unlock-inline-btn:hover {
  border-color: var(--cobalt) !important;
  background: #f2f6fc !important;
}

.projection-placeholder {
  height: 88px;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--hairline);
  font-size: 12.5px;
  color: var(--ink-tertiary);
}

.miniapp-row {
  margin-top: auto;
  padding-top: 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.miniapp-left {
  display: flex;
  align-items: center;
  gap: 18px;
  min-width: 0;
}

.qr-box {
  width: 72px;
  height: 72px;
  padding: 5px !important;
  border-radius: 6px;
  background: #ffffff !important;
  border: 1px solid var(--hairline) !important;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  overflow: hidden;
  transition:
    transform 0.2s var(--ease),
    border-color 0.2s ease;
}

.qr-box img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.qr-box:hover {
  transform: scale(1.05);
  border-color: var(--cobalt) !important;
}

.miniapp-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 3px;
}

.miniapp-desc {
  font-size: 12.5px;
  color: var(--ink-secondary);
  line-height: 1.5;
}

.qr-enlarge-btn {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink-secondary);
  background: var(--paper) !important;
  white-space: nowrap;
  padding: 7px 12px !important;
  border-radius: 6px;
  border: 1px solid var(--hairline) !important;
  transition: all 0.16s ease;
  flex-shrink: 0;
}

.qr-enlarge-btn:hover {
  border-color: var(--cobalt) !important;
  color: var(--cobalt);
}

/* Company Band & Colophon */
.company-band {
  padding: 56px 0;
  background: var(--paper-muted);
  border-bottom: 1px solid var(--hairline);
}

.company-grid {
  display: grid;
  grid-template-columns: 1.05fr 0.95fr;
  gap: 56px;
  align-items: start;
}

.company-eyebrow {
  font-family: var(--portal-mono);
  font-size: 11px;
  letter-spacing: 0.16em;
  color: var(--ink-tertiary);
  text-transform: uppercase;
  margin-bottom: 10px;
}

.company-name {
  font-size: 20px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.015em;
  margin-bottom: 12px !important;
}

.company-bio {
  font-size: 13.5px;
  color: var(--ink-secondary);
  line-height: 1.8;
  margin-bottom: 18px !important;
}

.company-quals {
  font-size: 12.5px;
  color: var(--ink);
  font-weight: 500;
  line-height: 1.7;
  padding-top: 14px;
  border-top: 1px solid var(--hairline);
}

.company-quals span {
  color: var(--ink-tertiary);
  margin: 0 7px;
  font-weight: 400;
}

.metrics-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border-top: 1px solid var(--ink);
  padding-top: 18px;
  margin-bottom: 22px;
}

.m-col {
  padding-right: 12px;
}

.m-col:not(:first-child) {
  padding-left: 16px;
  border-left: 1px solid var(--hairline);
}

.m-num {
  font-size: 28px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.03em;
  line-height: 1.1;
  margin-bottom: 5px;
}

.m-num sup {
  font-size: 14px;
  color: var(--cobalt);
  font-weight: 700;
  margin-left: 1px;
}

.m-label {
  font-size: 12px;
  color: var(--ink-secondary);
}

.clients-note {
  font-size: 12.5px;
  color: var(--ink-secondary);
  line-height: 1.7;
  padding-top: 16px;
  border-top: 1px solid var(--hairline);
}

.clients-note strong {
  color: var(--ink);
  font-weight: 600;
}

.colophon {
  padding: 20px 0;
  background: var(--paper);
  font-size: 12px;
  color: var(--ink-tertiary);
}

.colophon-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.colophon-group {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}

.colophon a {
  color: var(--ink-secondary);
  transition: color 0.15s ease;
}

.colophon a:hover {
  color: var(--cobalt);
}

/* Modal & Toast */
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(11, 18, 32, 0.5);
  backdrop-filter: blur(6px);
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.modal-panel {
  width: min(380px, 100%);
  background: var(--paper);
  border-radius: 10px;
  padding: 28px 24px 24px;
  position: relative;
  box-shadow: 0 28px 60px rgba(11, 18, 32, 0.24);
}

.modal-x {
  position: absolute;
  top: 14px;
  right: 14px;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  color: var(--ink-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}

.modal-x:hover {
  background: var(--paper-muted);
  color: var(--ink);
}

.modal-kicker {
  font-family: var(--portal-mono);
  font-size: 10.5px;
  letter-spacing: 0.14em;
  color: var(--ink-tertiary);
  margin-bottom: 6px;
}

.modal-title {
  font-size: 18px;
  font-weight: 700;
  margin-bottom: 6px !important;
}

.modal-desc {
  font-size: 12.5px;
  color: var(--ink-secondary);
  margin-bottom: 18px !important;
}

.modal-btn-row {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}

.modal-qr-stage {
  width: 210px;
  height: 210px;
  margin: 18px auto 14px;
  padding: 10px;
  border: 1px solid var(--hairline);
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal-qr-stage img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.modal-qr-desc {
  font-size: 12.5px;
  color: var(--ink-secondary);
  line-height: 1.6;
}

.modal-qr-hint {
  color: var(--ink-tertiary);
}

.field-input {
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--hairline-strong);
  border-radius: 6px;
  font-size: 14px;
  color: var(--ink);
  background: var(--paper);
  outline: none;
  transition: border-color 0.16s ease;
}

.field-input:focus {
  border-color: var(--cobalt);
}

.btn-solid {
  height: 40px;
  padding: 0 18px !important;
  border-radius: 6px;
  background: var(--cobalt) !important;
  color: #ffffff !important;
  font-size: 13.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: background 0.16s ease;
}

.btn-solid:hover {
  background: var(--cobalt-hover) !important;
}

.btn-solid:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-outline {
  height: 40px;
  padding: 0 14px !important;
  border-radius: 6px;
  border: 1px solid var(--hairline-strong) !important;
  background: var(--paper) !important;
  color: var(--ink-secondary) !important;
  font-size: 13px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: all 0.16s ease;
}

.btn-outline:hover {
  border-color: var(--cobalt) !important;
  color: var(--cobalt) !important;
}

.error-msg {
  font-size: 12.5px;
  color: var(--danger);
  margin-top: 8px !important;
}

.portal-toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--ink);
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 500;
  padding: 9px 16px;
  border-radius: 6px;
  z-index: 120;
}

/* Responsive */
@media (max-width: 1080px) {
  .wrap {
    padding: 0 24px;
  }
  .panel {
    padding: 32px 28px;
  }
  .diptych-frame {
    grid-template-columns: 1fr;
  }
  .panel-light {
    border-right: none;
    border-bottom: 1px solid var(--hairline);
  }
  .company-grid {
    grid-template-columns: 1fr;
    gap: 36px;
  }
}

@media (max-width: 640px) {
  .wrap {
    padding: 0 18px;
  }
  .top-link,
  .brand-slash,
  .brand-context {
    display: none;
  }
  .privacy-switch {
    border-left: none !important;
    padding-left: 0 !important;
  }
  .diptych-frame {
    border-left: none;
    border-right: none;
  }
  .panel {
    padding: 28px 0;
  }
  .panel-tint {
    margin: 0 -18px;
    padding: 28px 18px;
  }
  .value-strip {
    grid-template-columns: 1fr;
  }
  .value-cell:not(:first-child) {
    padding-left: 0;
    border-left: none;
    border-top: 1px solid var(--hairline);
  }
  .launch-row {
    flex-direction: column;
    align-items: stretch;
  }
  .cta-primary {
    justify-content: center;
  }
  .miniapp-row {
    flex-direction: column;
    align-items: flex-start;
  }
  .metrics-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    row-gap: 18px;
  }
  .m-col:nth-child(3) {
    padding-left: 0;
    border-left: none;
  }
}
</style>
