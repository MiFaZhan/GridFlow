<script setup lang="ts">
/**
 * 登录页：小怪兽眼色互动
 * 交互灵感来自 a97242689/animated-characters-login-page，按本项目设计语言重绘，未直接复用其代码与素材。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Hide, View, WarningFilled } from '@element-plus/icons-vue'
import { authApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import SliderCaptchaModal from '@/components/auth/SliderCaptchaModal.vue'
import gridflowLogo from '@/assets/gridflow-logo.svg'

const LAST_USERNAME_KEY = 'pm_last_username'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()

const savedUsername = (() => {
  try {
    return localStorage.getItem(LAST_USERNAME_KEY) || ''
  } catch {
    return ''
  }
})()

const loading = ref(false)
const errorMsg = ref('')
const rememberUsername = ref(Boolean(savedUsername))
const captchaEnabled = ref(true)
const captchaModalVisible = ref(false)
let loginConfigLoaded = false
let loginConfigPromise: Promise<void> | null = null
const form = reactive({
  username: savedUsername,
  password: ''
})

const usernameFocused = ref(false)
const passwordFocused = ref(false)
const passwordVisible = ref(false)
const loginState = ref<'idle' | 'failed' | 'success'>('idle')

const reduceMotion = ref(false)
const pointer = reactive({ x: 0, y: 0 })

const purpleRef = ref<HTMLElement | null>(null)
const blackRef = ref<HTMLElement | null>(null)
const orangeRef = ref<HTMLElement | null>(null)
const yellowRef = ref<HTMLElement | null>(null)

const purpleBlink = ref(false)
const blackBlink = ref(false)
let blinkTimers: number[] = []

const hasPassword = computed(() => form.password.length > 0)
const passwordActive = computed(() => passwordFocused.value || hasPassword.value)
const usernameActive = computed(() => usernameFocused.value && form.username.length > 0)
const hidingPassword = computed(
  () => passwordActive.value && !passwordVisible.value && loginState.value !== 'success'
)

/* ---------- Characters: eye tracking ---------- */

interface Look {
  x: number
  y: number
}

function follow(el: HTMLElement | null, max: number): Look {
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  const eyeX = rect.left + rect.width / 2
  const eyeY = rect.top + rect.height * 0.28
  const dx = pointer.x - eyeX
  const dy = pointer.y - eyeY
  const distance = Math.min(Math.hypot(dx, dy), max)
  const angle = Math.atan2(dy, dx)
  return {
    x: Math.round(Math.cos(angle) * distance * 10) / 10,
    y: Math.round(Math.sin(angle) * distance * 10) / 10
  }
}

const purpleLook = computed<Look>(() => {
  if (loginState.value === 'success') return { x: 0, y: -4 }
  if (passwordActive.value) return passwordVisible.value ? { x: 4, y: 3 } : { x: -4, y: -3 }
  if (usernameActive.value) return { x: 4, y: 2 }
  return follow(purpleRef.value, 4.2)
})

const blackLook = computed<Look>(() => {
  if (loginState.value === 'success') return { x: 0, y: -4 }
  if (passwordActive.value) return { x: -4, y: -3 }
  if (usernameActive.value) return { x: -4, y: 2 }
  return follow(blackRef.value, 3.6)
})

const orangeLook = computed<Look>(() => {
  if (loginState.value === 'success') return { x: 0, y: -3 }
  if (passwordActive.value) return { x: -3, y: -2 }
  return follow(orangeRef.value, 3)
})

const yellowLook = computed<Look>(() => {
  if (loginState.value === 'success') return { x: 0, y: -3 }
  if (passwordActive.value) return { x: 3, y: -2 }
  return follow(yellowRef.value, 3)
})

function pupilStyle(look: Look) {
  return { transform: 'translate(' + look.x + 'px, ' + look.y + 'px)' }
}

/* ---------- Characters: blink ---------- */

function scheduleBlink(target: Ref<boolean>, min: number, max: number) {
  const timer = window.setTimeout(() => {
    target.value = true
    window.setTimeout(() => {
      target.value = false
      scheduleBlink(target, min, max)
    }, 140)
  }, min + Math.random() * (max - min))
  blinkTimers.push(timer)
}

/* ---------- Characters: confetti ---------- */

interface ConfettiPiece {
  left: string
  delay: string
  duration: string
  color: string
  rotate: string
  drift: string
  size: string
}

const confettiPieces = ref<ConfettiPiece[]>([])

function burstConfetti() {
  const colors = ['#6C3FF5', '#FF9B6B', '#F2C94C', '#252525', '#3B82F6', '#2DD4BF']
  confettiPieces.value = Array.from({ length: 28 }, (_, index) => ({
    left: Math.round(Math.random() * 100) + '%',
    delay: Math.round(Math.random() * 240) + 'ms',
    duration: 760 + Math.round(Math.random() * 520) + 'ms',
    color: colors[index % colors.length],
    rotate: Math.round(Math.random() * 360) + 'deg',
    drift: (Math.random() * 160 - 80).toFixed(0) + 'px',
    size: 6 + Math.round(Math.random() * 7) + 'px'
  }))
}

function confettiStyle(piece: ConfettiPiece) {
  return [
    'left:' + piece.left,
    'animation-delay:' + piece.delay,
    'animation-duration:' + piece.duration,
    'background:' + piece.color,
    'width:' + piece.size,
    'height:' + piece.size,
    '--rot:' + piece.rotate,
    '--drift:' + piece.drift
  ].join(';')
}

/* ---------- Form ---------- */

watch(
  () => [form.username, form.password],
  () => {
    if (errorMsg.value) errorMsg.value = ''
    if (loginState.value === 'failed') loginState.value = 'idle'
  }
)

watch(
  () => form.password,
  (value) => {
    if (!value) passwordVisible.value = false
  }
)

function loadLoginConfig(): Promise<void> {
  if (loginConfigLoaded) return Promise.resolve()
  if (loginConfigPromise) return loginConfigPromise
  loginConfigPromise = authApi
    .loginConfig()
    .then((cfg) => {
      captchaEnabled.value = cfg.captchaEnabled
      loginConfigLoaded = true
    })
    .catch(() => {
      // 配置拉取异常时保守按开启处理，由服务端最终权威拦截
      captchaEnabled.value = true
    })
    .finally(() => {
      loginConfigPromise = null
    })
  return loginConfigPromise
}

async function performLogin(captchaToken?: string) {
  const username = form.username.trim()
  loading.value = true
  loginState.value = 'idle'
  try {
    await auth.login(username, form.password, captchaToken)
    try {
      if (rememberUsername.value) {
        localStorage.setItem(LAST_USERNAME_KEY, username)
      } else {
        localStorage.removeItem(LAST_USERNAME_KEY)
      }
    } catch {
      // ignore storage quota errors
    }
    loginState.value = 'success'
    burstConfetti()
    ElMessage.success('欢迎回来，' + (auth.user?.realName || username))
    await new Promise((resolve) => window.setTimeout(resolve, 680))
    const redirect =
      typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/')
        ? route.query.redirect
        : auth.getLandingPath()
    router.replace(redirect)
  } catch (err: unknown) {
    const e = err as {
      response?: { status?: number; data?: { message?: string; code?: string; requestId?: string } }
    }
    const status = e.response?.status
    const code = e.response?.data?.code
    const msg = e.response?.data?.message
    const requestId = e.response?.data?.requestId
    if (code === 'CAPTCHA_REQUIRED' || code === 'CAPTCHA_INVALID') {
      captchaEnabled.value = true
      captchaModalVisible.value = true
    }
    loginState.value = 'failed'
    if (!e.response) {
      errorMsg.value = '网络连接异常，请稍后重试'
    } else if (status && status >= 500 && requestId) {
      errorMsg.value = `${msg || '服务暂时不可用，请稍后重试'}（追踪号：${requestId}）`
    } else {
      errorMsg.value = msg || '账号或密码不正确，请核对后重试'
    }
  } finally {
    loading.value = false
  }
}

async function handleSubmit() {
  if (loading.value || loginState.value === 'success') return
  errorMsg.value = ''
  const username = form.username.trim()
  if (!username) {
    loginState.value = 'failed'
    errorMsg.value = '请输入登录账号后再试'
    return
  }
  if (!form.password) {
    loginState.value = 'failed'
    errorMsg.value = '请输入登录密码后再试'
    return
  }

  await loadLoginConfig()
  if (captchaEnabled.value) {
    captchaModalVisible.value = true
    return
  }

  await performLogin()
}

async function handleCaptchaVerified(captchaToken: string) {
  captchaModalVisible.value = false
  await performLogin(captchaToken)
}

/* ---------- Lifecycle ---------- */

function handlePointerMove(event: PointerEvent) {
  pointer.x = event.clientX
  pointer.y = event.clientY
}

onMounted(() => {
  void loadLoginConfig()
  reduceMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  pointer.x = window.innerWidth * 0.72
  pointer.y = window.innerHeight * 0.46
  window.addEventListener('pointermove', handlePointerMove, { passive: true })
  if (!reduceMotion.value) {
    scheduleBlink(purpleBlink, 3200, 7600)
    scheduleBlink(blackBlink, 4200, 8800)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', handlePointerMove)
  blinkTimers.forEach((timer) => window.clearTimeout(timer))
  blinkTimers = []
})
</script>

<template>
  <div class="login-page">
    <!-- 左：小怪兽互动舞台 -->
    <section class="showcase" aria-hidden="true">
      <div class="showcase-grid" />

      <header class="brand-bar">
        <div class="brand-mark">
          <img :src="gridflowLogo" alt="GridFlow · 格流" class="brand-logo" />
        </div>
        <div class="brand-copy">
          <span class="brand-name">GridFlow · 格流</span>
          <span class="brand-en font-mono-code">GRIDFLOW R&amp;D WORKSPACE</span>
        </div>
      </header>

      <div class="stage-wrap">
        <div class="stage">
          <div class="floor-shadow" />

          <div
            ref="purpleRef"
            class="character purple"
            :class="{ 'is-hiding': hidingPassword, 'is-sad': loginState === 'failed', 'is-happy': loginState === 'success' }"
          >
            <div class="eyes purple-eyes" :class="{ 'is-blinking': purpleBlink }">
              <span class="eyeball"><span class="pupil" :style="pupilStyle(purpleLook)" /></span>
              <span class="eyeball"><span class="pupil" :style="pupilStyle(purpleLook)" /></span>
            </div>
            <span class="mouth purple-mouth" :class="{ 'is-typing': passwordActive && !hidingPassword }" />
          </div>

          <div
            ref="blackRef"
            class="character black"
            :class="{ 'is-hiding': hidingPassword, 'is-sad': loginState === 'failed', 'is-happy': loginState === 'success' }"
          >
            <div class="eyes black-eyes" :class="{ 'is-blinking': blackBlink }">
              <span class="eyeball"><span class="pupil" :style="pupilStyle(blackLook)" /></span>
              <span class="eyeball"><span class="pupil" :style="pupilStyle(blackLook)" /></span>
            </div>
          </div>

          <div
            ref="orangeRef"
            class="character orange"
            :class="{ 'is-hiding': hidingPassword, 'is-sad': loginState === 'failed', 'is-happy': loginState === 'success' }"
          >
            <div v-if="!hidingPassword" class="eyes orange-eyes">
              <span class="dot-eye" :style="pupilStyle(orangeLook)" />
              <span class="dot-eye" :style="pupilStyle(orangeLook)" />
            </div>
            <div v-else class="hands">
              <span class="hand left" />
              <span class="hand right" />
            </div>
            <span class="mouth orange-mouth" :class="{ 'is-typing': passwordActive }" />
          </div>

          <div
            ref="yellowRef"
            class="character yellow"
            :class="{ 'is-hiding': hidingPassword, 'is-sad': loginState === 'failed', 'is-happy': loginState === 'success' }"
          >
            <div class="eyes yellow-eyes">
              <span class="dot-eye" :class="{ 'is-closed': hidingPassword }" :style="pupilStyle(yellowLook)" />
              <span class="dot-eye" :class="{ 'is-closed': hidingPassword }" :style="pupilStyle(yellowLook)" />
            </div>
            <span class="mouth yellow-mouth" />
          </div>
        </div>
      </div>

      <footer class="showcase-footer">
        <span>需求 · 迭代 · 交付 · 台账</span>
        <span>GridFlow Workspace</span>
      </footer>

      <div v-if="loginState === 'success'" class="confetti-layer">
        <span
          v-for="(piece, index) in confettiPieces"
          :key="index"
          class="confetti-piece"
          :style="confettiStyle(piece)"
        />
      </div>
    </section>

    <!-- 右：登录表单 -->
    <main class="auth-panel">
      <div class="auth-inner">
        <div class="mobile-brand">
          <img :src="gridflowLogo" alt="GridFlow" class="mobile-logo" />
          <div>
            <div class="mobile-brand-name">GridFlow · 格流</div>
            <div class="mobile-brand-sub">一站式研发协同平台</div>
          </div>
        </div>

        <p class="auth-eyebrow">内部研发协同入口</p>
        <h1 class="auth-title">欢迎回来</h1>
        <p class="auth-subtitle">使用团队账号登录，继续今天的研发工作。</p>

        <form class="login-form" novalidate @submit.prevent="handleSubmit">
          <div class="field">
            <label class="field-label" for="login-username">账号</label>
            <el-input
              id="login-username"
              v-model="form.username"
              size="large"
              placeholder="请输入用户名"
              autocomplete="username"
              :autofocus="!form.username"
              @focus="usernameFocused = true"
              @blur="usernameFocused = false"
            />
          </div>

          <div class="field">
            <label class="field-label" for="login-password">密码</label>
            <el-input
              id="login-password"
              v-model="form.password"
              size="large"
              :type="passwordVisible ? 'text' : 'password'"
              placeholder="请输入登录密码"
              autocomplete="current-password"
              @focus="passwordFocused = true"
              @blur="passwordFocused = false"
            >
              <template #suffix>
                <button
                  type="button"
                  class="pwd-toggle"
                  :aria-label="passwordVisible ? '隐藏密码' : '显示密码'"
                  @mousedown.prevent
                  @click="passwordVisible = !passwordVisible"
                >
                  <el-icon :size="16">
                    <Hide v-if="passwordVisible" />
                    <View v-else />
                  </el-icon>
                </button>
              </template>
            </el-input>
          </div>

          <div class="form-aux">
            <el-checkbox v-model="rememberUsername" class="remember-check">记住本次账号</el-checkbox>
            <span class="enter-hint font-mono-code">Enter 登录</span>
          </div>

          <div v-if="errorMsg" class="error-banner" role="alert">
            <el-icon :size="15" class="error-ico"><WarningFilled /></el-icon>
            <span>{{ errorMsg }}</span>
          </div>

          <button
            class="submit-btn"
            type="submit"
            :disabled="loading || loginState === 'success'"
            :class="{ 'is-success': loginState === 'success' }"
          >
            <span v-if="loading && loginState !== 'success'" class="spinner" aria-hidden="true" />
            <span>{{ loginState === 'success' ? '登录成功' : loading ? '正在验证身份…' : '登录工作台' }}</span>
            <svg v-if="loginState !== 'success'" class="submit-arrow" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M4 10h11m-4.5-4.5L15 10l-4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <svg v-else class="submit-arrow" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="m4 10.5 4 4 8-9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </form>

        <div class="auth-footer">
          <p>还没有账号或忘记密码？请联系研发管理员开通或重置。</p>
        </div>
      </div>
    </main>

    <SliderCaptchaModal
      v-model:visible="captchaModalVisible"
      @verified="handleCaptchaVerified"
    />
  </div>
</template>

<style scoped>
/* ==========================================================================
   页面骨架
   ========================================================================== */

.login-page {
  min-height: 100vh;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(430px, 0.85fr);
  background: var(--surface-card);
  color: var(--text-primary);
}

/* ==========================================================================
   左侧：小怪兽舞台
   ========================================================================== */

.showcase {
  position: relative;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  padding: 38px 46px 26px;
  overflow: hidden;
  background:
    radial-gradient(58% 52% at 30% 30%, oklch(1 0 0 / 0.9) 0%, oklch(1 0 0 / 0) 72%),
    linear-gradient(138deg, oklch(0.972 0.006 250) 0%, oklch(0.93 0.012 255) 100%);
  border-right: 1px solid oklch(0.9 0.012 252);
}

.showcase-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(oklch(0.25 0.02 255 / 0.042) 1px, transparent 1px),
    linear-gradient(90deg, oklch(0.25 0.02 255 / 0.042) 1px, transparent 1px);
  background-size: 34px 34px;
  mask-image: linear-gradient(to bottom, oklch(0 0 0 / 0.82), transparent 88%);
  -webkit-mask-image: linear-gradient(to bottom, oklch(0 0 0 / 0.82), transparent 88%);
  pointer-events: none;
}

.brand-bar {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 11px;
}

.brand-mark {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid oklch(0.9 0.012 252);
  display: grid;
  place-items: center;
  box-shadow: 0 4px 14px oklch(0.3 0.03 255 / 0.08);
}

.brand-logo {
  width: 23px;
  height: 23px;
  object-fit: contain;
}

.brand-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-name {
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
  line-height: 1.2;
}

.brand-en {
  font-size: 8.5px;
  letter-spacing: 0.19em;
  color: var(--text-muted);
  line-height: 1.2;
}

.stage-wrap {
  position: relative;
  z-index: 1;
  flex: 1;
  display: grid;
  place-items: center;
  padding: 8px 0 20px;
}

.stage {
  position: relative;
  width: 36em;
  height: 29.5em;
  font-size: clamp(10.5px, 1.15vw, 18px);
}

.floor-shadow {
  position: absolute;
  left: 2em;
  right: 2em;
  bottom: -0.4em;
  height: 1.5em;
  border-radius: 50%;
  background: radial-gradient(ellipse at center, oklch(0.25 0.02 255 / 0.19), transparent 70%);
  filter: blur(0.55em);
}

.character {
  position: absolute;
  bottom: 0;
  transform-origin: bottom center;
  animation: character-rise 0.9s var(--ease-out-expo) both;
  will-change: transform;
}

.purple {
  left: 4.6em;
  width: 10em;
  height: 23em;
  background: #6c3ff5;
  z-index: 1;
  animation-delay: 0.04s;
}

.black {
  left: 15em;
  width: 7.4em;
  height: 18em;
  background: #252525;
  z-index: 2;
  animation-delay: 0.14s;
}

.orange {
  left: -0.2em;
  width: 15em;
  height: 8.8em;
  background: #ff9b6b;
  border-radius: 8.8em 8.8em 0 0;
  z-index: 3;
  animation-delay: 0.24s;
}

.yellow {
  left: 21.4em;
  width: 8.4em;
  height: 11.6em;
  background: #f2c94c;
  border-radius: 4.4em 4.4em 0 0;
  z-index: 2;
  animation-delay: 0.34s;
}

/* 眼睛 */
.eyes {
  position: absolute;
  display: flex;
  align-items: center;
}

.eyeball {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #ffffff;
  border-radius: 50%;
  overflow: hidden;
  transition: height 0.14s ease, transform 0.25s var(--ease-out-expo);
}

.pupil {
  border-radius: 50%;
  background: #232323;
  transition: transform 0.14s ease-out;
  will-change: transform;
}

.purple-eyes {
  left: 4em;
  top: 5.5em;
  gap: 0.55em;
}

.purple-eyes .eyeball {
  width: 1.15em;
  height: 1.15em;
}

.purple-eyes .pupil {
  width: 0.46em;
  height: 0.46em;
}

.black-eyes {
  left: 2.6em;
  top: 4em;
  gap: 0.45em;
}

.black-eyes .eyeball {
  width: 0.98em;
  height: 0.98em;
}

.black-eyes .pupil {
  width: 0.4em;
  height: 0.4em;
}

.orange-eyes {
  left: 8.05em;
  top: 3.05em;
  gap: 1.2em;
}

.yellow-eyes {
  left: 3.65em;
  top: 3.45em;
  gap: 0.8em;
}

.dot-eye {
  width: 0.52em;
  height: 0.52em;
  border-radius: 50%;
  background: #232323;
  transition: transform 0.14s ease-out, height 0.14s ease, width 0.14s ease;
  will-change: transform;
}

.dot-eye.is-closed {
  height: 0.1em;
  width: 0.8em;
  border-radius: 999px;
}

/* 眨眼 */
.purple-eyes.is-blinking .eyeball,
.black-eyes.is-blinking .eyeball {
  height: 0.1em;
}

/* 密码遮挡态 */
.purple.is-hiding .eyeball,
.black.is-hiding .eyeball {
  transform: scaleY(0.42);
}

.orange.is-hiding .orange-mouth {
  width: 0.48em;
  height: 0.48em;
  border-radius: 50%;
}

.hands {
  position: absolute;
  left: 7.45em;
  top: 2.42em;
  width: 3.45em;
  height: 1.4em;
  z-index: 2;
}

.hand {
  position: absolute;
  top: 0;
  width: 1.42em;
  height: 1.42em;
  border-radius: 50%;
  background: #f78f5d;
  box-shadow: 0 0.13em 0.28em oklch(0.4 0.08 35 / 0.2);
  animation: hand-pop 0.24s var(--ease-out-expo) both;
}

.hand.left {
  left: 0;
}

.hand.right {
  right: 0;
  animation-delay: 0.04s;
}

/* 嘴巴 */
.mouth {
  position: absolute;
  display: block;
  background: #232323;
  transition: width 0.22s var(--ease-out-expo), height 0.22s var(--ease-out-expo), border-radius 0.22s var(--ease-out-expo);
}

.purple-mouth {
  left: 4.32em;
  top: 8.1em;
  width: 0.92em;
  height: 0.44em;
  border-radius: 0 0 1em 1em;
}

.purple-mouth.is-typing {
  width: 0.56em;
  height: 0.56em;
  border-radius: 50%;
}

.purple.is-sad .purple-mouth {
  border-radius: 1em 1em 0 0;
}

.purple.is-happy .purple-mouth {
  width: 1.15em;
  height: 0.52em;
  border-radius: 0 0 1em 1em;
}

.orange-mouth {
  left: 8.9em;
  top: 5.32em;
  width: 0.7em;
  height: 0.34em;
  border-radius: 0 0 0.8em 0.8em;
  z-index: 2;
}

.orange.is-sad .orange-mouth {
  border-radius: 0.8em 0.8em 0 0;
}

.orange.is-happy .orange-mouth {
  width: 0.85em;
  height: 0.46em;
}

.yellow-mouth {
  left: 3.35em;
  top: 5.75em;
  width: 1.55em;
  height: 0.14em;
  border-radius: 999px;
}

.yellow.is-sad .yellow-mouth {
  border-radius: 999px;
  transform: rotate(-7deg);
}

.yellow.is-happy .yellow-mouth {
  width: 1.1em;
  height: 0.4em;
  border-radius: 0 0 1em 1em;
  transform: none;
}

/* 底部注脚 */
.showcase-footer {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.09em;
  color: var(--text-muted);
  text-transform: uppercase;
}

/* 彩纸 */
.confetti-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 8;
}

.confetti-piece {
  position: absolute;
  top: -12px;
  border-radius: 2px;
  opacity: 0;
  animation-name: confetti-fall;
  animation-timing-function: cubic-bezier(0.18, 0.62, 0.36, 1);
  animation-fill-mode: forwards;
  will-change: transform, opacity;
}

@keyframes character-rise {
  from {
    opacity: 0;
    transform: translateY(1.8em);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes hand-pop {
  from {
    opacity: 0;
    transform: translateY(0.9em) scale(0.6);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes confetti-fall {
  0% {
    opacity: 0;
    transform: translate3d(0, -20px, 0) rotate(var(--rot, 0deg));
  }
  8% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--drift, 0px), 82vh, 0) rotate(calc(var(--rot, 0deg) + 560deg));
  }
}

/* ==========================================================================
   右侧：登录面板
   ========================================================================== */

.auth-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 48px 56px;
  background: var(--surface-card);
}

.auth-inner {
  width: 100%;
  max-width: 382px;
  animation: auth-in 0.7s var(--ease-out-expo) both;
  animation-delay: 0.08s;
}

@keyframes auth-in {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.mobile-brand {
  display: none;
}

.auth-eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}

.auth-eyebrow::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22c55e;
  box-shadow: 0 0 0 4px oklch(0.72 0.16 150 / 0.16);
}

.auth-title {
  margin: 20px 0 0;
  font-size: 35px;
  line-height: 1.16;
  font-weight: 750;
  letter-spacing: -0.035em;
  color: var(--text-primary);
}

.auth-subtitle {
  margin: 10px 0 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--text-secondary);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 23px;
  margin-top: 36px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.field-label {
  font-size: 12.5px;
  font-weight: 650;
  letter-spacing: 0.02em;
  color: var(--text-primary);
}

.field :deep(.el-input__wrapper) {
  min-height: 42px;
  padding: 0 0 9px;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  border-bottom: 1px solid var(--border-default);
  transition: border-color 160ms var(--ease-out-expo), box-shadow 160ms var(--ease-out-expo);
}

.field :deep(.el-input__wrapper:hover) {
  border-bottom-color: var(--border-strong);
}

.field :deep(.el-input__wrapper.is-focus) {
  border-bottom-color: var(--brand-primary);
  box-shadow: inset 0 -1.5px 0 var(--brand-primary);
}

.field :deep(.el-input__inner) {
  height: 34px;
  padding: 0;
  font-size: 15px;
  color: var(--text-primary);
}

.field :deep(.el-input__inner::placeholder) {
  color: var(--text-muted);
}

.field :deep(.el-input__suffix) {
  padding-right: 2px;
}

.pwd-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  border-radius: 5px;
  transition: color 150ms var(--ease-out-expo), background-color 150ms var(--ease-out-expo);
}

.pwd-toggle:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.form-aux {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: -5px;
}

.remember-check :deep(.el-checkbox__label) {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.enter-hint {
  padding: 3px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  background: var(--surface-hover);
  font-size: 10px;
  color: var(--text-muted);
}

.error-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--status-danger-border);
  border-radius: 9px;
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  font-size: 12.5px;
  line-height: 1.55;
}

.error-ico {
  margin-top: 2px;
  flex-shrink: 0;
}

.submit-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  height: 50px;
  margin-top: 4px;
  padding: 0 20px;
  border: 0;
  border-radius: 10px;
  background: #161616;
  color: #ffffff;
  font-family: inherit;
  font-size: 14.5px;
  font-weight: 650;
  letter-spacing: 0.03em;
  cursor: pointer;
  box-shadow: 0 8px 20px oklch(0.15 0.01 250 / 0.16);
  transition:
    background-color 160ms var(--ease-out-expo),
    transform 160ms var(--ease-out-expo),
    box-shadow 160ms var(--ease-out-expo);
}

.submit-btn:hover:not(:disabled) {
  background: #000000;
  transform: translateY(-1px);
  box-shadow: 0 12px 26px oklch(0.15 0.01 250 / 0.22);
}

.submit-btn:active:not(:disabled) {
  transform: translateY(0);
}

.submit-btn:disabled {
  cursor: wait;
  opacity: 0.82;
}

.submit-btn.is-success:disabled {
  cursor: default;
  opacity: 1;
}

.submit-btn:focus-visible {
  outline: 2px solid var(--brand-primary);
  outline-offset: 3px;
}

.submit-arrow {
  width: 18px;
  height: 18px;
  transition: transform 200ms var(--ease-out-expo);
}

.submit-btn:hover:not(:disabled) .submit-arrow {
  transform: translateX(3px);
}

.spinner {
  width: 15px;
  height: 15px;
  border: 2px solid oklch(1 0 0 / 0.38);
  border-top-color: #ffffff;
  border-radius: 50%;
  animation: spin 0.75s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.auth-footer {
  margin-top: 30px;
  padding-top: 18px;
  border-top: 1px solid var(--border-subtle);
}

.auth-footer p {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-muted);
}

/* ==========================================================================
   响应式
   ========================================================================== */

@media (max-width: 1180px) {
  .login-page {
    grid-template-columns: minmax(0, 1.03fr) minmax(410px, 0.97fr);
  }

  .showcase {
    padding: 32px 34px 22px;
  }

  .auth-panel {
    padding: 40px 40px;
  }
}

@media (max-width: 960px) {
  .login-page {
    display: block;
    min-height: 100vh;
    background:
      radial-gradient(70% 36% at 50% 0%, oklch(0.94 0.03 256 / 0.55), transparent 70%),
      var(--surface-card);
  }

  .showcase {
    display: none;
  }

  .auth-panel {
    min-height: 100vh;
    padding: 34px 24px;
    background: transparent;
  }

  .auth-inner {
    max-width: 390px;
  }

  .mobile-brand {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 34px;
    padding-bottom: 22px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .mobile-logo {
    width: 34px;
    height: 34px;
    object-fit: contain;
  }

  .mobile-brand-name {
    font-size: 13.5px;
    font-weight: 700;
    line-height: 1.3;
  }

  .mobile-brand-sub {
    margin-top: 3px;
    font-size: 11px;
    color: var(--text-muted);
  }

  .auth-title {
    font-size: 31px;
  }
}

@media (max-height: 780px) and (min-width: 961px) {
  .showcase {
    padding-top: 26px;
    padding-bottom: 18px;
  }

  .stage {
    font-size: clamp(10.5px, 1.2vw, 15px);
  }

  .auth-panel {
    padding-top: 32px;
    padding-bottom: 32px;
  }

  .auth-title {
    font-size: 31px;
  }

  .login-form {
    gap: 20px;
    margin-top: 28px;
  }

  .auth-footer {
    margin-top: 24px;
    padding-top: 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .character,
  .auth-inner,
  .hand,
  .confetti-piece {
    animation: none !important;
  }
}
</style>
