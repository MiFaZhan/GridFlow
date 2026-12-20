import { ref } from 'vue'
import { buildAttachmentDownloadUrl, type EmbeddedAttachment } from '@proj-manager/shared'

const previewVisible = ref(false)
const activeAttachment = ref<EmbeddedAttachment | null>(null)

export function openAttachmentPreview(attachment: EmbeddedAttachment) {
  activeAttachment.value = { ...attachment }
  previewVisible.value = true
}

export function closeAttachmentPreview() {
  previewVisible.value = false
}

export function triggerAttachmentDownload(attachment: Pick<EmbeddedAttachment, 'url' | 'name'>) {
  const downloadUrl = buildAttachmentDownloadUrl(attachment.url)
  if (!downloadUrl) return
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('pm_token') : null
  if (downloadUrl.startsWith('/api/') && downloadUrl.includes('internal-notes') && token) {
    void fetch(downloadUrl, {
      credentials: 'same-origin',
      headers: { Authorization: `Bearer ${token}` }
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.blob()
      })
      .then((blob) => {
        const blobUrl = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = blobUrl
        link.download = attachment.name || 'attachment'
        link.rel = 'noopener noreferrer'
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000)
      })
      .catch(() => {
        // fallback to direct link
        const link = document.createElement('a')
        link.href = downloadUrl
        link.download = attachment.name || 'attachment'
        link.rel = 'noopener noreferrer'
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
      })
    return
  }
  const link = document.createElement('a')
  link.href = downloadUrl
  link.download = attachment.name || 'attachment'
  link.rel = 'noopener noreferrer'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

export function useAttachmentPreviewState() {
  return {
    previewVisible,
    activeAttachment,
    openAttachmentPreview,
    closeAttachmentPreview,
    triggerAttachmentDownload
  }
}
