/** The 5.x Claude models reject temperature and Top P. */
export function acceptsSampling(modelId: string): boolean {
  return !/claude-(haiku|sonnet|opus)-5/.test(modelId);
}
