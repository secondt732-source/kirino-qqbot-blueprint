export function gatewayExtensionsEnabled(api) {
  const ext = api.config?.()?.ext;
  if (ext?.["kirino-ambient"]?.onebotStandardOnly === true) return false;
  return ext?.["kirino-chat"]?.onebotStandardOnly !== true;
}
