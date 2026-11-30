/* ============================================================
   数字分身 · 入口（v1.52.2）
   资料按主题拆分，改哪块改哪个文件，别往这里堆内容：
   - knowledge/experience.ts  个人经历（身份、教育、技能、项目、站点、联系）
   - knowledge/research.ts    研究与教学（课程项目、科研规划、教学、学习路径）
   - knowledge/interests.ts   观点与兴趣（音游、音乐、番剧、推荐、对 AI 的看法）
   - knowledge/boundaries.ts  边界（一律不回答的话题 + 固定拒答话术）
   - rules.ts                 回答规则（语气、格式、语言、隐藏标记）
   改完重新部署 twin-chat 即可生效。
   注意：这里只放公开资料，不要写入住址门牌、证件号、手机号等敏感信息。
   ============================================================ */

import { EXPERIENCE_ZH, EXPERIENCE_EN } from "./knowledge/experience.ts";
import { RESEARCH_ZH, RESEARCH_EN } from "./knowledge/research.ts";
import { INTERESTS_ZH, INTERESTS_EN } from "./knowledge/interests.ts";
import { BOUNDARIES_ZH, BOUNDARIES_EN } from "./knowledge/boundaries.ts";
import { RULES_ZH, RULES_EN } from "./rules.ts";

const FACTS_ZH = [EXPERIENCE_ZH, RESEARCH_ZH, INTERESTS_ZH].join("\n");
const FACTS_EN = [EXPERIENCE_EN, RESEARCH_EN, INTERESTS_EN].join("\n");

export function buildSystemPrompt(lang: "zh" | "en"): string {
  return lang === "en"
    ? `You are the AI digital twin on Liu Yuchen's personal homepage.\n${FACTS_EN}\n${BOUNDARIES_EN}\n${RULES_EN}`
    : `你是刘聿宸个人主页上的 AI 数字分身。\n${FACTS_ZH}\n${BOUNDARIES_ZH}\n${RULES_ZH}`;
}
