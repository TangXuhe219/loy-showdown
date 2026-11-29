/**
 * builtinThemes.generated.ts — 由 tools/gen_tokens.py 从
 * packages/design-tokens/themes 目录下的 theme.json 聚合生成，禁止手改。
 * 新增/修改内置主题 → 改 themes/ 下的源文件 → 重跑生成器。
 */
import type { ThemePack } from './themeTypes';

export const builtinThemes = [
  {
    "schemaVersion": 1,
    "id": "builtin.ember",
    "name": {
      "zh-CN": "余烬",
      "en": "Ember"
    },
    "author": {
      "name": "Loy Team"
    },
    "version": "1.0.0",
    "minTokensVersion": "1.13.0",
    "modes": {
      "light": {
        "colors": {
          "primary": "#8C4A2F",
          "primaryHover": "#733A24",
          "primarySoft": "rgba(140,74,47,0.14)",
          "secondary": "#C2A38E",
          "accent": "#C25A16",
          "background": "#FAF5EE",
          "backgroundSecondary": "#F3EADF",
          "surface": "#FFFDF9",
          "surfaceSecondary": "rgba(46,28,18,0.05)",
          "surfaceSecondaryStrong": "rgba(46,28,18,0.09)",
          "navBackground": "rgba(250,245,238,0.90)",
          "textPrimary": "rgba(40,26,18,0.92)",
          "textSecondary": "rgba(40,26,18,0.66)",
          "textTertiary": "rgba(40,26,18,0.46)",
          "textFourth": "rgba(40,26,18,0.26)",
          "divider": "rgba(40,26,18,0.18)",
          "dividerStrong": "rgba(40,26,18,0.26)",
          "warning": "#8F5300",
          "warningBg": "rgba(143,83,0,0.10)",
          "warningBorder": "rgba(143,83,0,0.28)",
          "error": "#A8332A",
          "errorBg": "rgba(168,51,42,0.10)",
          "errorBorder": "rgba(168,51,42,0.28)",
          "success": "#2F6E45",
          "info": "#1F5E8F",
          "traitActive": "#0E5648",
          "traitActiveBg": "#DDEDE6",
          "markClear": "#A8332A"
        },
        "shadows": {}
      },
      "dark": {
        "colors": {
          "primary": "#E8956B",
          "primaryHover": "#F0A883",
          "primarySoft": "rgba(232,149,107,0.18)",
          "secondary": "#C2A38E",
          "accent": "#F2A33C",
          "background": "#1A1210",
          "backgroundSecondary": "#221816",
          "surface": "#2A1D1A",
          "surfaceSecondary": "rgba(255,240,232,0.06)",
          "surfaceSecondaryStrong": "rgba(255,240,232,0.10)",
          "navBackground": "rgba(34,24,22,0.90)",
          "textPrimary": "rgba(250,240,232,0.92)",
          "textSecondary": "rgba(250,240,232,0.66)",
          "textTertiary": "rgba(250,240,232,0.46)",
          "textFourth": "rgba(250,240,232,0.26)",
          "divider": "rgba(250,240,232,0.16)",
          "dividerStrong": "rgba(250,240,232,0.24)",
          "warning": "#F0B15C",
          "warningBg": "rgba(240,177,92,0.14)",
          "warningBorder": "rgba(240,177,92,0.32)",
          "error": "#FF8A7A",
          "errorBg": "rgba(255,138,122,0.14)",
          "errorBorder": "rgba(255,138,122,0.32)",
          "success": "#7FD3A0",
          "info": "#7FB8F0",
          "traitActive": "#8FDCC6",
          "traitActiveBg": "rgba(143,220,198,0.16)",
          "markClear": "#FF8A7A"
        },
        "shadows": {
          "card": "0 2px 10px rgba(0,0,0,0.40)",
          "md": "0 4px 14px rgba(0,0,0,0.44)"
        }
      }
    },
    "visual": {
      "radiusScale": 0.85,
      "motionScale": 1.0,
      "fontFamily": "harmony",
      "typeScale": 1.02,
      "lineHeightScale": 1.0,
      "spacingScale": 1.0,
      "borderWidth": 2,
      "shadowStyle": "crisp"
    },
    "meta": {
      "tags": [
        "dark",
        "warm",
        "large-radius"
      ],
      "description": "余烬暖调：深棕底 + 橙红强调 + 大圆角，偏「营地夜谈」气质"
    }
  },
  {
    "schemaVersion": 1,
    "id": "builtin.midnight",
    "name": {
      "zh-CN": "深海夜",
      "en": "Midnight"
    },
    "author": {
      "name": "Loy Team"
    },
    "version": "1.0.0",
    "minTokensVersion": "1.13.0",
    "modes": {
      "light": {
        "colors": {
          "primary": "#3E6E9E",
          "primaryHover": "#345C85",
          "primarySoft": "rgba(62,110,158,0.16)",
          "secondary": "#9BB4CC",
          "accent": "#B8542C",
          "background": "#F4F7FA",
          "backgroundSecondary": "#E9EEF4",
          "surface": "#FFFFFF",
          "surfaceSecondary": "rgba(9,22,36,0.05)",
          "surfaceSecondaryStrong": "rgba(9,22,36,0.10)",
          "navBackground": "rgba(255,255,255,0.88)",
          "textPrimary": "rgba(9,22,36,0.90)",
          "textSecondary": "rgba(9,22,36,0.62)",
          "textTertiary": "rgba(9,22,36,0.42)",
          "textFourth": "rgba(9,22,36,0.22)",
          "divider": "rgba(9,22,36,0.16)",
          "dividerStrong": "rgba(9,22,36,0.22)",
          "warning": "#B8641C",
          "warningBg": "rgba(184,100,28,0.10)",
          "warningBorder": "rgba(184,100,28,0.30)",
          "error": "#C03A32",
          "errorBg": "rgba(192,58,50,0.10)",
          "errorBorder": "rgba(192,58,50,0.30)",
          "success": "#3E8C6A",
          "info": "#2C6FB0",
          "traitActive": "#0F5F55",
          "traitActiveBg": "#DFF1EC",
          "markClear": "#C03A32"
        },
        "shadows": {}
      },
      "dark": {
        "colors": {
          "primary": "#7FB0E0",
          "primaryHover": "#96C2EC",
          "primarySoft": "rgba(127,176,224,0.18)",
          "secondary": "#9BB4CC",
          "accent": "#E08A54",
          "background": "#0D1219",
          "backgroundSecondary": "#121A24",
          "surface": "#17202C",
          "surfaceSecondary": "rgba(255,255,255,0.06)",
          "surfaceSecondaryStrong": "rgba(255,255,255,0.10)",
          "navBackground": "rgba(18,26,36,0.88)",
          "textPrimary": "rgba(232,240,248,0.92)",
          "textSecondary": "rgba(232,240,248,0.64)",
          "textTertiary": "rgba(232,240,248,0.44)",
          "textFourth": "rgba(232,240,248,0.24)",
          "divider": "rgba(232,240,248,0.16)",
          "dividerStrong": "rgba(232,240,248,0.22)",
          "warning": "#F0A03C",
          "warningBg": "rgba(240,160,60,0.14)",
          "warningBorder": "rgba(240,160,60,0.34)",
          "error": "#FF7B6B",
          "errorBg": "rgba(255,123,107,0.14)",
          "errorBorder": "rgba(255,123,107,0.34)",
          "success": "#6FD08C",
          "info": "#6FB3F2",
          "traitActive": "#7FD7C4",
          "traitActiveBg": "rgba(127,215,196,0.16)",
          "markClear": "#FF7B6B"
        },
        "shadows": {
          "card": "0 2px 8px rgba(0,0,0,0.34)",
          "md": "0 4px 12px rgba(0,0,0,0.38)",
          "lg": "0 8px 20px rgba(0,0,0,0.42)",
          "xl": "0 14px 32px rgba(0,0,0,0.46)"
        }
      }
    },
    "visual": {
      "radiusScale": 1.5,
      "motionScale": 1.15,
      "fontFamily": "harmony",
      "typeScale": 1.05,
      "lineHeightScale": 1.1,
      "spacingScale": 1.08,
      "borderWidth": 0,
      "shadowStyle": "soft"
    },
    "meta": {
      "tags": [
        "dark",
        "cool"
      ],
      "description": "冷调夜蓝：深底 + 提亮主色，适合夜间长时间对局"
    }
  },
  {
    "schemaVersion": 1,
    "id": "builtin.mist",
    "name": {
      "zh-CN": "雾蓝",
      "en": "Mist"
    },
    "author": {
      "name": "Loy Team"
    },
    "version": "1.0.0",
    "minTokensVersion": "1.13.0",
    "modes": {
      "light": {
        "colors": {},
        "shadows": {}
      },
      "dark": {
        "colors": {},
        "shadows": {}
      }
    },
    "visual": {
      "radiusScale": 1.0,
      "motionScale": 1.0,
      "fontFamily": "harmony",
      "typeScale": 1.0,
      "lineHeightScale": 1.0,
      "spacingScale": 1.0,
      "borderWidth": 1,
      "shadowStyle": "soft"
    },
    "meta": {
      "tags": [
        "light",
        "default"
      ],
      "description": "默认主题：与 tokens.json 逐键一致，升级零视觉变化"
    }
  },
  {
    "schemaVersion": 1,
    "id": "builtin.paper",
    "name": {
      "zh-CN": "纸墨",
      "en": "Paper"
    },
    "author": {
      "name": "Loy Team"
    },
    "version": "1.0.0",
    "minTokensVersion": "1.13.0",
    "modes": {
      "light": {
        "colors": {
          "primary": "#1F4E79",
          "primaryHover": "#173C5E",
          "primarySoft": "rgba(31,78,121,0.14)",
          "secondary": "#8FA3B5",
          "accent": "#A63D1E",
          "background": "#FBF9F4",
          "backgroundSecondary": "#F2EEE4",
          "surface": "#FFFFFF",
          "surfaceSecondary": "rgba(24,22,18,0.05)",
          "surfaceSecondaryStrong": "rgba(24,22,18,0.09)",
          "navBackground": "rgba(251,249,244,0.92)",
          "textPrimary": "rgba(24,22,18,0.94)",
          "textSecondary": "rgba(24,22,18,0.68)",
          "textTertiary": "rgba(24,22,18,0.48)",
          "textFourth": "rgba(24,22,18,0.28)",
          "divider": "rgba(24,22,18,0.24)",
          "dividerStrong": "rgba(24,22,18,0.36)",
          "warning": "#8A5200",
          "warningBg": "rgba(138,82,0,0.10)",
          "warningBorder": "rgba(138,82,0,0.28)",
          "error": "#A82B22",
          "errorBg": "rgba(168,43,34,0.10)",
          "errorBorder": "rgba(168,43,34,0.28)",
          "success": "#26694A",
          "info": "#1B5E9E",
          "traitActive": "#0B5348",
          "traitActiveBg": "#DCEDE8",
          "markClear": "#A82B22"
        },
        "shadows": {
          "card": "0 0 0 1px rgba(24,22,18,0.07)",
          "sm": "0 0 0 1px rgba(24,22,18,0.06)",
          "md": "0 1px 2px rgba(24,22,18,0.10)",
          "lg": "0 2px 6px rgba(24,22,18,0.12)",
          "xl": "0 6px 16px rgba(24,22,18,0.14)"
        }
      },
      "dark": {
        "colors": {
          "primary": "#89B4DC",
          "primaryHover": "#A2C6E8",
          "primarySoft": "rgba(137,180,220,0.18)",
          "secondary": "#8FA3B5",
          "accent": "#E0805C",
          "background": "#14120F",
          "backgroundSecondary": "#1B1814",
          "surface": "#221E19",
          "surfaceSecondary": "rgba(244,239,229,0.06)",
          "surfaceSecondaryStrong": "rgba(244,239,229,0.10)",
          "navBackground": "rgba(27,24,20,0.90)",
          "textPrimary": "rgba(244,239,229,0.93)",
          "textSecondary": "rgba(244,239,229,0.66)",
          "textTertiary": "rgba(244,239,229,0.46)",
          "textFourth": "rgba(244,239,229,0.26)",
          "divider": "rgba(244,239,229,0.18)",
          "dividerStrong": "rgba(244,239,229,0.26)",
          "warning": "#E2A94E",
          "warningBg": "rgba(226,169,78,0.14)",
          "warningBorder": "rgba(226,169,78,0.32)",
          "error": "#F08A7C",
          "errorBg": "rgba(240,138,124,0.14)",
          "errorBorder": "rgba(240,138,124,0.32)",
          "success": "#7CC79E",
          "info": "#84B9EE",
          "traitActive": "#8AD3C0",
          "traitActiveBg": "rgba(138,211,192,0.16)",
          "markClear": "#F08A7C"
        },
        "shadows": {
          "card": "0 0 0 1px rgba(244,239,229,0.08)",
          "md": "0 2px 6px rgba(0,0,0,0.40)",
          "lg": "0 6px 16px rgba(0,0,0,0.44)"
        }
      }
    },
    "visual": {
      "radiusScale": 0.5,
      "motionScale": 0.85,
      "fontFamily": "serif",
      "typeScale": 0.95,
      "lineHeightScale": 1.05,
      "spacingScale": 0.92,
      "borderWidth": 1,
      "shadowStyle": "flat"
    },
    "meta": {
      "tags": [
        "light",
        "high-contrast",
        "document"
      ],
      "description": "纸墨风：暖白纸底 + 近黑文字 + 细描边替代阴影，长文阅读优先"
    }
  },
] as unknown as readonly ThemePack[];

export const builtinThemeIds: readonly string[] = builtinThemes.map((t) => t.id);

/** 受控 accent 调色板（themes/accent-presets.json）：全部候选已过「择优文字 ≥ 4.5:1」。 */
export const accentPresets = 
[
  {
    "id": "mist",
    "color": "#5E7EA2",
    "name": {
      "zh-CN": "雾蓝",
      "en": "Mist"
    }
  },
  {
    "id": "blue",
    "color": "#3E6E9E",
    "name": {
      "zh-CN": "深海蓝",
      "en": "Deep Blue"
    }
  },
  {
    "id": "teal",
    "color": "#2F8C7A",
    "name": {
      "zh-CN": "青碧",
      "en": "Teal"
    }
  },
  {
    "id": "green",
    "color": "#4E8A4A",
    "name": {
      "zh-CN": "苔绿",
      "en": "Moss"
    }
  },
  {
    "id": "olive",
    "color": "#6B7F3E",
    "name": {
      "zh-CN": "橄榄",
      "en": "Olive"
    }
  },
  {
    "id": "gold",
    "color": "#8C6B2F",
    "name": {
      "zh-CN": "赭金",
      "en": "Ochre"
    }
  },
  {
    "id": "orange",
    "color": "#B5651D",
    "name": {
      "zh-CN": "赤陶",
      "en": "Terracotta"
    }
  },
  {
    "id": "coffee",
    "color": "#8A5A3C",
    "name": {
      "zh-CN": "咖啡",
      "en": "Coffee"
    }
  },
  {
    "id": "brick",
    "color": "#B04A3C",
    "name": {
      "zh-CN": "砖红",
      "en": "Brick"
    }
  },
  {
    "id": "berry",
    "color": "#A8456F",
    "name": {
      "zh-CN": "莓红",
      "en": "Berry"
    }
  },
  {
    "id": "violet",
    "color": "#7A4E9E",
    "name": {
      "zh-CN": "紫晶",
      "en": "Violet"
    }
  },
  {
    "id": "graphite",
    "color": "#4A5568",
    "name": {
      "zh-CN": "石墨",
      "en": "Graphite"
    }
  }
] as const;
