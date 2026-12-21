export function modelLogo(name:string,id:string,provider:string = ''):Resource {
  const key = [name,id,provider].join(' ').toLowerCase();
  if (/deepseek/.test(key)) return $r('app.media.pricing_deepseek');
  if (/happyhorse/.test(key)) return $r('app.media.pricing_happyhorse');
  if (/minimax|hailuo/.test(key)) return $r('app.media.pricing_minimax');
  if (/kimi/.test(key)) return $r('app.media.pricing_kimi');
  if (/glm|zhipu/.test(key)) return $r('app.media.pricing_zhipu');
  if (/doubao|seedance|seedream/.test(key)) return $r('app.media.pricing_volcengine');
  if (/qwen|wan/.test(key)) return $r('app.media.pricing_qwen');
  return $r('app.media.pricing_cpu');
}
