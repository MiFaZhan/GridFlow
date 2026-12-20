/** 登录人机验证与登录配置 DTO */

export type LoginCaptchaMode = 'slider'

export interface LoginConfigDTO {
  captchaEnabled: boolean
  captchaMode: LoginCaptchaMode
}

export interface SliderCaptchaChallengeDTO {
  captchaId: string
  width: number
  height: number
  puzzleWidth: number
  puzzleHeight: number
  puzzleY: number
  backgroundImage: string
  puzzleImage: string
  expiresInSec: number
}

export interface SliderCaptchaTrailPoint {
  x: number
  y: number
  t: number
}

export interface SliderCaptchaVerifyPayload {
  captchaId: string
  x: number
  durationMs: number
  trail: SliderCaptchaTrailPoint[]
}

export interface SliderCaptchaVerifyResultDTO {
  captchaToken: string
  expiresInSec: number
}
