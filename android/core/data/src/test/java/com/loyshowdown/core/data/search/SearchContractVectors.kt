package com.loyshowdown.core.data.search

// 由 tools/gen_search_assets.mjs 生成，禁止手改。
// 契约向量（ADR-121）：与 docs/data/search_contract_vectors.json / Web 测试同一份。
internal object SearchContractVectors {

    /** 契约向量 JSON（原始文本，测试端用 gson 解析）。 */
    val JSON: String = """{
  "version": 1,
  "normalize": [
    {
      "in": "火龙",
      "out": "火龙"
    },
    {
      "in": "火 龙",
      "out": "火龙"
    },
    {
      "in": "  火\t龙\n",
      "out": "火龙"
    },
    {
      "in": "Ｆull－width１２３",
      "out": "full-width123"
    },
    {
      "in": "霹雳​迪迪",
      "out": "霹雳迪迪"
    },
    {
      "in": "无 敌",
      "out": "无敌"
    },
    {
      "in": "無敵戰神DQ",
      "out": "无敌战神dq",
      "fold": {
        "無": "无",
        "敵": "敌",
        "戰": "战"
      }
    },
    {
      "in": "Nü",
      "out": "nv"
    },
    {
      "in": "ＡＢＣ",
      "out": "abc"
    }
  ],
  "matchField": [
    {
      "field": "火龙",
      "keyword": "龙",
      "match": true
    },
    {
      "field": "火龙",
      "keyword": "huolong",
      "match": true
    },
    {
      "field": "火龙",
      "keyword": "hl",
      "match": true
    },
    {
      "field": "火龙",
      "keyword": "huo",
      "match": true
    },
    {
      "field": "火龙",
      "keyword": "huolo",
      "match": true
    },
    {
      "field": "火龙",
      "keyword": "long",
      "match": true
    },
    {
      "field": "超级火龙",
      "keyword": "huolong",
      "match": true
    },
    {
      "field": "火龙",
      "keyword": "hua",
      "match": false
    },
    {
      "field": "火龙",
      "keyword": "水箭龟",
      "match": false
    },
    {
      "field": "长耳兔",
      "keyword": "changertu",
      "match": true
    },
    {
      "field": "长耳兔",
      "keyword": "zhangertu",
      "match": true
    },
    {
      "field": "长耳兔",
      "keyword": "cet",
      "match": true
    },
    {
      "field": "重光",
      "keyword": "chongguang",
      "match": true
    },
    {
      "field": "重光",
      "keyword": "zhongguang",
      "match": true
    },
    {
      "field": "女娲",
      "keyword": "nvwa",
      "match": true
    },
    {
      "field": "女娲",
      "keyword": "nüwa",
      "match": true
    },
    {
      "field": "无敌战神DQ",
      "keyword": "wudi",
      "match": true
    },
    {
      "field": "无敌战神DQ",
      "keyword": "dq",
      "match": true
    },
    {
      "field": "无敌战神DQ",
      "keyword": "戰神",
      "match": true,
      "fold": {
        "戰": "战"
      }
    },
    {
      "field": "火 龙",
      "keyword": "火龙",
      "match": true
    },
    {
      "field": "火 龙",
      "keyword": "hl",
      "match": true
    },
    {
      "field": "霹雳​迪迪",
      "keyword": "pilididi",
      "match": true
    },
    {
      "field": "数字技能120",
      "keyword": "120",
      "match": true
    },
    {
      "field": "能力提升（大）",
      "keyword": "nenglitisheng",
      "match": true
    },
    {
      "field": "能力提升（大）",
      "keyword": "大",
      "match": true
    },
    {
      "field": "技能威力",
      "keyword": "wl",
      "match": true
    },
    {
      "field": "技能威力",
      "keyword": "weili",
      "match": true
    },
    {
      "field": "",
      "keyword": "火",
      "match": false
    },
    {
      "field": "火龙",
      "keyword": "",
      "match": false
    }
  ],
  "parseKeywords": [
    {
      "query": "火龙 水箭龟",
      "out": [
        "火龙",
        "水箭龟"
      ]
    },
    {
      "query": "火龙,水箭龟",
      "out": [
        "火龙",
        "水箭龟"
      ]
    },
    {
      "query": "火龙，水箭龟、草",
      "out": [
        "火龙",
        "水箭龟",
        "草"
      ]
    },
    {
      "query": "火龙;水箭龟；草",
      "out": [
        "火龙",
        "水箭龟",
        "草"
      ]
    },
    {
      "query": "  火龙   火龙  ",
      "out": [
        "火龙"
      ]
    },
    {
      "query": "Ａ Ｂ",
      "out": [
        "a",
        "b"
      ]
    },
    {
      "query": "",
      "out": []
    },
    {
      "query": " ,，;；、  ",
      "out": []
    }
  ],
  "filter": [
    {
      "name": "单关键词命中",
      "items": [
        {
          "id": "a",
          "fields": [
            "火龙",
            "火系"
          ]
        },
        {
          "id": "b",
          "fields": [
            "水箭龟",
            "水系"
          ]
        }
      ],
      "query": "火龙",
      "expect": [
        "a"
      ]
    },
    {
      "name": "多关键词 AND 优先",
      "items": [
        {
          "id": "a",
          "fields": [
            "火龙",
            "火系"
          ]
        },
        {
          "id": "b",
          "fields": [
            "火龙草",
            "草系"
          ]
        }
      ],
      "query": "火龙 草",
      "expect": [
        "b"
      ]
    },
    {
      "name": "AND 空则 OR 回退（命中词数降序，同数保持原序）",
      "items": [
        {
          "id": "a",
          "fields": [
            "火龙",
            "火系"
          ]
        },
        {
          "id": "b",
          "fields": [
            "水箭龟",
            "水系"
          ]
        }
      ],
      "query": "火龙 水",
      "expect": [
        "a",
        "b"
      ]
    },
    {
      "name": "拼音首字母命中",
      "items": [
        {
          "id": "a",
          "fields": [
            "火龙",
            "火系"
          ]
        },
        {
          "id": "b",
          "fields": [
            "水箭龟",
            "水系"
          ]
        }
      ],
      "query": "hl",
      "expect": [
        "a"
      ]
    },
    {
      "name": "空查询返回全量（原序）",
      "items": [
        {
          "id": "a",
          "fields": [
            "火龙"
          ]
        },
        {
          "id": "b",
          "fields": [
            "水系"
          ]
        }
      ],
      "query": "  ",
      "expect": [
        "a",
        "b"
      ]
    },
    {
      "name": "描述字段参与（名称未命中）",
      "items": [
        {
          "id": "a",
          "fields": [
            "某技能",
            "对目标造成156点固定伤害"
          ]
        },
        {
          "id": "b",
          "fields": [
            "另一技能",
            "提升自身物攻"
          ]
        }
      ],
      "query": "156",
      "expect": [
        "a"
      ]
    },
    {
      "name": "零宽/全角归一后命中",
      "items": [
        {
          "id": "a",
          "fields": [
            "霹雳​迪迪"
          ]
        },
        {
          "id": "b",
          "fields": [
            "火龙"
          ]
        }
      ],
      "query": "霹雳迪迪",
      "expect": [
        "a"
      ]
    },
    {
      "name": "繁简折叠（查询繁体，字段简体）",
      "items": [
        {
          "id": "a",
          "fields": [
            "无敌战神"
          ]
        },
        {
          "id": "b",
          "fields": [
            "火龙"
          ]
        }
      ],
      "query": "無敵",
      "fold": {
        "無": "无",
        "敵": "敌"
      },
      "expect": [
        "a"
      ]
    },
    {
      "name": "缺席字段（null）不炸",
      "items": [
        {
          "id": "a",
          "fields": [
            null,
            "火龙"
          ]
        }
      ],
      "query": "hl",
      "expect": [
        "a"
      ]
    }
  ],
  "rank": [
    {
      "name": "精确 > 前缀 > 包含",
      "fields": [
        {
          "id": "contains",
          "fields": [
            [
              "超级火龙",
              0
            ]
          ]
        },
        {
          "id": "exact",
          "fields": [
            [
              "火龙",
              0
            ]
          ]
        },
        {
          "id": "prefix",
          "fields": [
            [
              "火龙果",
              0
            ]
          ]
        }
      ],
      "query": "火龙",
      "expectOrder": [
        "exact",
        "prefix",
        "contains"
      ]
    },
    {
      "name": "字段优先级参与（名称优先于描述）",
      "fields": [
        {
          "id": "desc",
          "fields": [
            [
              "某技能",
              0
            ],
            [
              "威力提升火龙",
              1
            ]
          ]
        },
        {
          "id": "name",
          "fields": [
            [
              "火龙之力",
              0
            ]
          ]
        }
      ],
      "query": "火龙",
      "expectOrder": [
        "name",
        "desc"
      ]
    },
    {
      "name": "AND 模式任一关键词全字段未命中 → 落选",
      "fields": [
        {
          "id": "a",
          "fields": [
            [
              "火龙",
              0
            ]
          ]
        },
        {
          "id": "b",
          "fields": [
            [
              "水箭龟",
              0
            ]
          ]
        }
      ],
      "query": "火龙 水",
      "expectOrder": [
        "a",
        "b"
      ]
    }
  ]
}"""
}
