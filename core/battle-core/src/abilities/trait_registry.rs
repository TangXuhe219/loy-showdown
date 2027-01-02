use std::collections::HashMap;

use super::r#trait::Trait;
use crate::models::pet_battle_state::PetBattleState;

/// 特性注册表。
///
/// 按特性名注册 [Trait] 实例，引擎通过 [resolve] 方法查询当前精灵的特性。
/// 未注册的特性名回退到 None（由调用方决定默认行为）。
pub struct TraitRegistry {
    pub(crate) rules: std::sync::Arc<crate::balance::BattleRules>,
    traits: HashMap<String, Box<dyn Trait>>,
}

impl TraitRegistry {
    pub(crate) fn bind_parameters(&mut self, rules: std::sync::Arc<crate::balance::BattleRules>) {
        if self.rules.season6.is_some() || rules.season6.is_some() {
            for &name in crate::season6::leaders::NAMES {
                if let Some(season) = &rules.season6 {
                    let handler = crate::season6::leaders::Leader(name, season.clone());
                    self.traits.insert(name.to_owned(), Box::new(handler));
                } else {
                    self.traits.remove(name);
                }
            }
        }
        for handler in self.traits.values_mut() {
            handler.bind_parameters(&rules);
        }
        self.rules = rules;
    }


    /// 创建空的特性注册表。
    pub fn new() -> Self {
        Self {
            rules: std::sync::Arc::new(crate::balance::BattleRules::UPSTREAM),
            traits: HashMap::new(),
        }
    }

    /// 创建包含所有已实现特性的默认注册表。
    ///
    /// 当前已注册特性（第一批 7 + 第二批 13 + 第三批 12 = 共 32 个）：
    /// - NoTrait（空特性，未注册名回退）
    /// - 氧循环（草系技能后回复10%生命）
    /// - 缩壳（防御技能能耗-2）
    /// - 消波块（地系技能能耗-水系技能数）
    /// - 挺起胸脯（原始能耗1的技能威力+50%）
    /// - 碰瓷（恶系技能后敌方能量-2）
    /// - 刺肤（受击后50威力无属性反击）
    /// - 不移（无额外效果攻击技能威力+30%）
    /// - 勇敢（原始能耗>3的技能威力+40%）
    /// - 观星（敌方星陨印记×15%地系威力）
    /// - 冻土（每冰系技能+10%地系威力）
    /// - 目空（非光系技能威力+25%）
    /// - 顺风（先手时威力+50%）
    /// - 破空（先手时威力+75%）
    /// - 毒蘑菇（回合末偷取敌方1能量）
    /// - 养分重吸收（回合末自身+3能量）
    /// - 生长（回合末回复12%生命）
    /// - 保守派（总能耗<4时双防+80%）
    /// - 囤积（每能量双防+10%）
    /// - 壮胆（有虫系队友时双攻+50%）
    /// - 嫁祸（每失去25%生命连击+2）
    /// - 自由飘（每层萌化连击+2）
    /// - 咔咔冲刺（先手后连击+1累积）
    /// - 乘风连击（翼系技能后连击+1累积）
    /// - 偏振（受携带系别攻击-40%）
    /// - 完全偏振（抵抗携带系别攻击）
    /// - 惊吓（攻击方能量0时免疫）
    /// - 逐魂鸟（能耗<=1时免疫）
    /// - 绝对秩序（非本系攻击-50%）
    /// - 诈死（阵亡少扣1命）
    /// - 化茧（致命伤害免疫+萌化）
    /// - 不朽（4回合后复活）
    pub fn default_registry() -> Self {
        let mut reg = Self::new();
        // 第一批
        reg.register("氧循环", Box::new(super::OxygenCycleTrait));
        reg.register("缩壳", Box::new(super::ShellTuckTrait));
        reg.register("消波块", Box::new(super::XiaoBoKuaiTrait));
        reg.register("挺起胸脯", Box::new(super::TingQiXiongPuTrait));
        reg.register("碰瓷", Box::new(super::PengCiTrait));
        reg.register("刺肤", Box::new(super::CiFuTrait));
        // 第二批 - 被动查询型
        reg.register("不移", Box::new(super::BuYiTrait));
        reg.register("勇敢", Box::new(super::YongGanTrait));
        reg.register("观星", Box::new(super::GuanXingTrait));
        reg.register("冻土", Box::new(super::DongTuTrait));
        reg.register("目空", Box::new(super::MuKongTrait));
        reg.register("顺风", Box::new(super::ShunFengTrait));
        reg.register("破空", Box::new(super::PoKongTrait));
        // 第二批 - 通知型
        reg.register("毒蘑菇", Box::new(super::DuMoGuTrait));
        reg.register("养分重吸收", Box::new(super::YangFenZhongXiShouTrait));
        reg.register("生长", Box::new(super::ShengZhangTrait));
        // 第二批 - 条件属性加成型
        reg.register("保守派", Box::new(super::BaoShouPaiTrait));
        reg.register("囤积", Box::new(super::TunJiTrait));
        reg.register("壮胆", Box::new(super::ZhuangDanTrait));
        // 第三批 - 连击加成型
        reg.register("嫁祸", Box::new(super::JiaHuoTrait));
        reg.register("自由飘", Box::new(super::ZiYouPiaoTrait));
        reg.register("咔咔冲刺", Box::new(super::KaKaChongCiTrait));
        reg.register("乘风连击", Box::new(super::ChengFengLianJiTrait));
        // 第三批 - 属性克制覆盖型
        reg.register("偏振", Box::new(super::PolarizationTrait));
        reg.register("完全偏振", Box::new(super::QuanBianZhenTrait));
        // 第三批 - 独立乘算减伤型
        reg.register("惊吓", Box::new(super::JingXiaTrait));
        reg.register("逐魂鸟", Box::new(super::ZhuHunNiaoTrait));
        reg.register("绝对秩序", Box::new(super::AbsoluteOrderTrait));
        // 第三批 - 阵亡相关型
        reg.register("诈死", Box::new(super::ZhaSiTrait));
        reg.register("化茧", Box::new(super::HuaJianTrait));
        reg.register("不朽", Box::new(super::BuXiuTrait));
        // 第四批 - 能量干扰型
        reg.register("小偷小摸", Box::new(super::XiaoTouXiaoMoTrait));
        reg.register("大捞一笔", Box::new(super::DaLaoYiBiTrait));
        reg.register("做噩梦", Box::new(super::ZuoEMengTrait));
        reg.register("石天平", Box::new(super::ShiTianPingTrait));
        reg.register("吸积盘", Box::new(super::XiJiPanTrait));
        // 第四批 - 入场效果型
        reg.register("渴求", Box::new(super::KeQiuTrait));
        reg.register("专注力", Box::new(super::ZhuanZhuLiTrait));
        reg.register("全神贯注", Box::new(super::QuanShenGuanZhuTrait));
        reg.register("虫群鼓舞", Box::new(super::ChongQunGuWuTrait));
        reg.register("稀兽花宝", Box::new(super::XiShouHuaBaoTrait));
        // 第四批 - 被动光环型
        reg.register("冰封", Box::new(super::BingFengTrait));
        reg.register("复方汤剂", Box::new(super::FuFangTangJiTrait));
        reg.register("哨兵", Box::new(super::ShaoBingTrait));
        reg.register("预警", Box::new(super::YuJingTrait));
        reg.register("先知", Box::new(super::XianZhiTrait));
        // 第四批 - buff 继承型
        reg.register("洁癖", Box::new(super::JiePiTrait));
        reg.register("木桶戏法", Box::new(super::MuTongXiFaTrait));
        reg.register("孤傲", Box::new(super::GuAoTrait));
        // 第五批 - 毒队
        reg.register("下黑手", Box::new(super::XiaHeiShouTrait));
        reg.register("毒牙", Box::new(super::DuYaTrait));
        reg.register("生物碱", Box::new(super::ShengWuJianTrait));
        reg.register("高浓生物碱", Box::new(super::GaoNongShengWuJianTrait));
        reg.register("溶解扩散", Box::new(super::RongJieKuoSanTrait));
        reg.register("溶解腐蚀", Box::new(super::RongJieFuShiTrait));
        reg.register("毒腺", Box::new(super::DuXianTrait));
        // 第五批 - 火队
        reg.register("助燃", Box::new(super::ZhuRanTrait));
        reg.register("爆燃", Box::new(super::BaoRanTrait));
        reg.register("浸润", Box::new(super::JinRunTrait));
        reg.register("蒸汽膨胀", Box::new(super::ZhengQiPengZhangTrait));
        reg.register("淬炼火", Box::new(super::CuiLianHuoTrait));
        // 第五批 - 水队
        reg.register("水翼推进", Box::new(super::ShuiYiTuiJinTrait));
        reg.register("水翼飞升", Box::new(super::ShuiYiFeiShengTrait));
        reg.register("浪潮", Box::new(super::LangChaoTrait));
        // 第五批 - 地脉系列
        reg.register("地脉", Box::new(super::DiMaiTrait));
        reg.register("地脉馈赠", Box::new(super::DiMaiKuiZengTrait));
        reg.register("散热", Box::new(super::SanReTrait));
        // （2026-09-21 删除「打雪仗」注册：种子库无此名、零宠物携带——
        //   其语义与官方「结晶水」逐字相同，为错名残留副本；结晶水已由
        //   JieJingShuiTrait 正确注册。E 检查口径：注册名必须在种子库。）
        // 第五批 - 印记相关
        reg.register("蚀刻", Box::new(super::ShiKeTrait));
        reg.register("扫拖一体", Box::new(super::SaTuoYiTiTrait));
        reg.register("特殊清洁场景", Box::new(super::TeShuQingJieChangJingTrait));
        reg.register("灰色肖像", Box::new(super::HuiSeXiaoXiangTrait));
        reg.register("电子音乐", Box::new(super::DianZiYinYueTrait));
        // 第六批 - 迅捷特性
        reg.register("快锤", Box::new(super::KuaiChuiTrait));
        reg.register("暴食", Box::new(super::BaoShiTrait));
        reg.register("翼轴", Box::new(super::YiZhouTrait));
        reg.register("起飞加速", Box::new(super::QiFeiJiaSuTrait));
        // 第六批 - 应对相关
        reg.register("野性感官", Box::new(super::YeXingGanGuanTrait));
        reg.register("圣火骑士", Box::new(super::ShengHuoQiShiTrait));
        reg.register("思维之盾", Box::new(super::SiWeiZhiDunTrait));
        reg.register("威慑", Box::new(super::WeiSheTrait));
        reg.register("斗技", Box::new(super::DouJiTrait));
        reg.register("指挥家", Box::new(super::ZhiHuiJiaTrait));
        // 第六批 - 永久累积型
        reg.register("蓄电池", Box::new(super::XuDianChiTrait));
        reg.register("超级电池", Box::new(super::ChaoJiDianChiTrait));
        reg.register("鼓气", Box::new(super::GuQiTrait));
        reg.register("三鼓作气", Box::new(super::SanGuZuoQiTrait));
        reg.register("恶魔的晚宴", Box::new(super::EMoDeWanYanTrait));
        // 第六批 - 复杂机制型
        reg.register("衡量", Box::new(super::HengLiangTrait));
        reg.register("营养液泡", Box::new(super::YingYangYePaoTrait));
        reg.register("嫉妒", Box::new(super::JiDuTrait));
        reg.register("游弋", Box::new(super::YouYiTrait));
        reg.register("洄游", Box::new(super::HuiYouTrait));
        reg.register("噼啪！", Box::new(super::PiPaTrait));
        reg.register("生物电", Box::new(super::ShengWuDianTrait));
        reg.register("虚假宝箱", Box::new(super::XuJiaBaoXiangTrait));
        reg.register("振奋虫心", Box::new(super::ZhenFenChongXinTrait));
        reg.register("坚韧铠甲", Box::new(super::JianRenKaiJiaTrait));
        // 第七批 - 阶段3.16剩余
        reg.register("变形活画", Box::new(super::BianXingHuoHuaTrait));
        reg.register("血型吸引", Box::new(super::XueXingXiYinTrait));
        reg.register("月光审判", Box::new(super::YueGuangShenPanTrait));
        reg.register("绒粉星光", Box::new(super::RongFenXingGuangTrait));
        reg.register("图书守卫者", Box::new(super::TuShuShouWeiZheTrait));
        reg.register("构装契约者", Box::new(super::GouZhuangQiYueZheTrait));
        reg.register("虫群突袭", Box::new(super::ChongQunTuXiTrait));
        reg.register("张弛有度", Box::new(super::ZhangChiYouDuTrait));
        reg.register("扩散侵蚀", Box::new(super::KuoSanQinShiTrait));
        reg.register("茶多酚", Box::new(super::ChaDuoFenTrait));
        reg.register("吉利丁片", Box::new(super::JiLiDingPianTrait));
        reg.register("美拉德反应", Box::new(super::MeiLaDeFanYingTrait));
        reg.register("月牙雪糕", Box::new(super::YueYaXueGaoTrait));
        reg.register("煤渣草", Box::new(super::MeiZhaCaoTrait));
        reg.register("焰色反应", Box::new(super::YanSeFanYingTrait));
        // 第七批 - 阶段3.17
        reg.register("守望星", Box::new(super::ShouWangXingTrait));
        reg.register("贪心算法", Box::new(super::TanXinSuanFaTrait));
        reg.register("大火球", Box::new(super::DaHuoQiuTrait));
        reg.register("展翅", Box::new(super::ZhanChiTrait));
        reg.register("对流", Box::new(super::DuiLiuTrait));
        reg.register("大雪球", Box::new(super::DaXueQiuTrait));
        reg.register("合拍", Box::new(super::HePaiTrait));
        reg.register("留学生", Box::new(super::LiuXueShengTrait));
        reg.register("盲从", Box::new(super::MangCongTrait));
        reg.register("拉拉队长", Box::new(super::LaLaDuiZhangTrait));
        reg.register("换碟", Box::new(super::HuanDieTrait));
        reg.register("魔术帽", Box::new(super::MoShuMaoTrait));
        reg.register("戏耍", Box::new(super::XiShuaTrait));
        reg.register("系统发育", Box::new(super::XiTongFaYuTrait));
        reg.register("星地善良", Box::new(super::XingDiShanLiangTrait));
        reg.register("搜刮", Box::new(super::SouGuaTrait));
        reg.register("安可", Box::new(super::AnKeTrait));
        reg.register("双向光速", Box::new(super::ShuangXiangGuangSuTrait));
        reg.register("陨落", Box::new(super::YunLuoTrait));
        reg.register("契约的形状", Box::new(super::QiYueDeXingZhuangTrait));
        // 第七批 - 阶段E-4及后续
        reg.register("狂欢开始", Box::new(super::KuangHuanKaiShiTrait));
        reg.register("冰雪魂魄", Box::new(super::BingXueHunPoTrait));
        reg.register("流沙统治者", Box::new(super::LiuShaTongZhiZheTrait));
        reg.register("滴眼液", Box::new(super::DiYanYeTrait));
        reg.register("友谊之果", Box::new(super::YouYiZhiGuoTrait));
        reg.register("莫比乌斯", Box::new(super::MoBiWuSiTrait));
        reg.register("不死鸟", Box::new(super::BuSiNiaoTrait));
        reg.register("扎手", Box::new(super::ZhaShouTrait));
        reg.register("穹顶之下", Box::new(super::QiongDingZhiXiaTrait));
        reg.register("守望者", Box::new(super::ShouWangZheTrait));
        reg.register("爆裂玉米", Box::new(super::BaoLieYuMiTrait));
        reg.register("守护之心", Box::new(super::ShouHuZhiXinTrait));
        reg.register("和弦共振", Box::new(super::HeXianGongZhenTrait));
        reg.register("迎宾", Box::new(super::YingBinTrait));
        reg.register("强制过滤", Box::new(super::QiangZhiGuoLvTrait));
        reg.register("盛宴", Box::new(super::ShengYanTrait));
        reg.register("草木苏醒时", Box::new(super::CaoMuSuXingShiTrait));
        reg.register("上锁", Box::new(super::ShangSuoTrait));
        reg.register("扫荡", Box::new(super::SaoDangTrait));
        // 第七批 - 选择系统
        reg.register("光度换算", Box::new(super::GuangDuHuanSuanTrait));
        reg.register("长久保存制法", Box::new(super::ChangJiuBaoCunZhiFaTrait));
        reg.register("异类", Box::new(super::YiLeiTrait));
        reg.register("一意孤行", Box::new(super::YiYiGuXingTrait));
        reg.register("有求必应", Box::new(super::YouQiuBiYingTrait));
        reg.register("猫精灵的礼物", Box::new(super::MaoJingLingDeLiWuTrait));
        // 第七批 - 阶段I4
        reg.register("净化", Box::new(super::JingHuaTrait));
        reg.register("滋养", Box::new(super::ZiYangTrait));
        reg.register("点燃", Box::new(super::DianRanTrait));
        reg.register("裁决", Box::new(super::CaiJueTrait));
        reg.register("齐鸣", Box::new(super::QiMingTrait));
        reg.register("盘根木", Box::new(super::PanGenMuTrait));
        reg.register("王子的诺言", Box::new(super::WangZiDeNuoYanTrait));
        reg.register("整点报时", Box::new(super::ZhengDianBaoShiTrait));
        reg.register("噼啪噼啪！", Box::new(super::PiPaTrait));
        reg.register("瞳中倒影", Box::new(super::TongZhongDaoYingTrait));
        reg.register("贪得无厌", Box::new(super::TanDeWuYanTrait));
        reg.register("诅咒", Box::new(super::ZuZhouTrait));
        reg.register("安眠", Box::new(super::AnMianTrait));
        reg.register("博物", Box::new(super::BoWuTrait));
        // 第八批 - 条件型被动
        reg.register("悲悯", Box::new(super::BeiMinTrait));
        reg.register("悼亡", Box::new(super::DaoWangTrait));
        reg.register("得寸进尺", Box::new(super::DeCunJinChiTrait));
        // 第八批 - 通知型
        reg.register("最好的伙伴", Box::new(super::ZuiHaoDeHuoBanTrait));
        reg.register("深层氧循环", Box::new(super::DeepOxygenCycleTrait));
        reg.register("腐植循环", Box::new(super::FuZhiXunHuanTrait));
        reg.register("快充", Box::new(super::KuaiChongTrait));
        reg.register("石头大餐", Box::new(super::ShiTouDaCanTrait));
        reg.register("灵魂灼伤", Box::new(super::LingHunZhuoShangTrait));
        reg.register("电流刺激", Box::new(super::DianLiuCiJiTrait));
        reg.register("超负荷", Box::new(super::ChaoFuTrait));
        reg.register("加个雪球", Box::new(super::JiaGeXueQiuTrait));
        reg.register("捉迷藏", Box::new(super::ZhuoMiCangTrait));
        reg.register("抓到你了", Box::new(super::ZhuaDaoNiLeTrait));
        reg.register("泛音列", Box::new(super::FanYinLieTrait));
        reg.register("飓风", Box::new(super::JuFengTrait));
        reg.register("付给恶魔的赎价", Box::new(super::FuGeiEMoDeShuJiaTrait));
        // 第八批 - 查询型
        reg.register("坠星", Box::new(super::ZhuiXingTrait));
        reg.register("共鸣", Box::new(super::GongMingTrait));
        reg.register("夺目", Box::new(super::DuoMuTrait));
        // 第八批 - 纯标记型
        reg.register("无忧无虑", Box::new(super::WuYouWuLvTrait));
        // 第九批 - 场下累积型
        reg.register("身经百练", Box::new(super::ShenJingBaiLianTrait));
        reg.register("拨浪鼓", Box::new(super::BoLangGuTrait));
        reg.register("渗透", Box::new(super::ShenTouTrait));
        reg.register("定向精炼", Box::new(super::DingXiangJingLianTrait));
        // 第九批 - 应对进化型
        reg.register("腾挪", Box::new(super::TengNuoTrait));
        reg.register("保卫", Box::new(super::BaoWeiTrait));
        reg.register("好象坏象", Box::new(super::HaoXiangHuaiXiangTrait));
        // 第九批 - 脱离型
        reg.register("奔波命", Box::new(super::BenPoMingTrait));
        reg.register("警惕", Box::new(super::JingTiTrait));
        reg.register("防过载保护", Box::new(super::FangGuoZaiBaoHuTrait));
        // 第九批 - 能量/能耗相关
        reg.register("慢热型", Box::new(super::ManReXingTrait));
        reg.register("多人宿舍", Box::new(super::DuoRenSuSheTrait));
        struct HappyChime { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(HappyChime);
        impl Trait for HappyChime {
    crate::balance::bind_handler!();
            fn on_turn_end(&self, ctx: &mut dyn crate::engine::effect_context::EffectContext, side: usize) {
                use crate::models::{battle_state::Weather, status_effect::StatusType};
                if ctx.get_weather() == Weather::Dreamland {
                    ctx.add_status_with_source(1 - side, StatusType::Parasite, self.bound_rules().param_i32(621, 3), side);
                    ctx.add_log("  [幸福铃音] 尝试施加3层寄生".to_owned());
                }
            }
        }
        reg.register("幸福铃音", Box::new(HappyChime));
        reg.register("珊瑚骨", Box::new(super::ShanHuGuTrait));
        // 第九批 - 传动/位置相关
        reg.register("机械变式", Box::new(super::JiXieBianShiTrait));
        reg.register("向心力", Box::new(super::XiangXinLiTrait));
        // 第九批 - 入场快照型
        reg.register("守护者", Box::new(super::ShouHuZheTrait));
        reg.register("铃兰晚钟", Box::new(super::LingLanWanZhongTrait));
        // 第九批 - 纯标记型
        reg.register("吟游之弦", Box::new(super::YinYouZhiXianTrait));
        reg.register("相争", Box::new(super::XiangZhengTrait));
        reg.register("御驾亲征", Box::new(super::YuJiaQinZhengTrait));
        // 第十批 - 状态监听型
        reg.register("耐活王", Box::new(super::NaiHuoWangTrait));
        reg.register("仁心", Box::new(super::RenXinTrait));
        // 第十批 - 查询型
        reg.register("冰钻", Box::new(super::BingZuanTrait));
        // ── S5 爆料批（ADR-202 B1 · 2026-10-27，文本定稿见
        // docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md）──
        // B3 补落（2026-10-27）：霞光梦境/等级系扩展就位后随批实现
        reg.register("恶龙的奢望", Box::new(super::ELongDeSheWangTrait));
        reg.register("环天顶弧", Box::new(super::HuanTianDingGuTrait));
        reg.register("储备金", Box::new(super::ChuBeiJinTrait));
        reg.register("护犊", Box::new(super::HuDuTrait));
        reg.register("换牙", Box::new(super::HuanYaTrait));
        reg.register("沙滩节拍", Box::new(super::ShaTanJiePaiTrait));
        reg.register("高吹雪", Box::new(super::GaoChuiXueTrait));
        reg.register("虫草多糖", Box::new(super::ChongCaoDuoTangTrait));
        reg.register("剪影", Box::new(super::JianYingTrait));
        reg.register("银头寸", Box::new(super::YinTouCunTrait));
        // 游戏的本质：ADR-303 已按社区实测效果表落码（白板已移除，DBT-ENGINE-028-⑥ 解除阻塞）。
        reg.register("游戏的本质", Box::new(super::YouXiDeBenZhiTrait));
        // ── ADR-304：S5 未注册特性补实五条（直读语义，待实机验证 DBT-ENGINE-041）──
        reg.register("吐水", Box::new(super::TuShuiTrait));
        reg.register("深层侵蚀", Box::new(super::ShenCengQinShiTrait));
        reg.register("烈冰钻", Box::new(super::LieBingZuanTrait));
        reg.register("圣龙的心愿", Box::new(super::ShengLongDeXinYuanTrait));
        reg.register("圣龙的守护", Box::new(super::ShengLongDeShouHuTrait));
        reg.register("倾轧", Box::new(super::QingYaTrait));
        reg.register("涂鸦", Box::new(super::TuYaTrait));
        reg.register("正位宝剑", Box::new(super::ZhengWeiBaoJianTrait));
        reg.register("宝剑王牌", Box::new(super::BaoJianWangPaiTrait));
        reg.register("无差别过滤", Box::new(super::WuChaBieGuoLvTrait));
        reg.register("侵蚀", Box::new(super::QinShiTrait));
        // 第十批 - 通知型
        reg.register("养分内循环", Box::new(super::YangFenNeiXunHuanTrait));
        reg.register("花精灵", Box::new(super::HuaJingLingTrait));
        // 第十批 - 纯标记型
        reg.register("连续负荷", Box::new(super::LianXuFuHeTrait));
        reg.register("盲拧", Box::new(super::MangNingTrait));
        // 第十批 - 别名/白板
        reg.register("\u{201C}国王\u{201D}的威严", Box::new(super::GuoWangDeWeiYanTrait));
        reg.register("天通地明", Box::new(super::TianTongDiMingTrait));
        // S4 批次（2026-09 更新，ADR-042 批次 1）
        // 热成像/冷光源：上回合系别条件威力型（系别历史基建）
        reg.register("热成像", Box::new(super::ReChengXiangTrait));
        reg.register("冷光源", Box::new(super::LengGuangYuanTrait));
        // 宇宙之眼：印记条件物防型
        reg.register("宇宙之眼", Box::new(super::YuZhouZhiYanTrait));
        // 结晶水：初始能量 + 入场前冰系累计回能型
        reg.register("结晶水", Box::new(super::JieJingShuiTrait));
        // ADR-042 批次 2：入场快照型（复用系别历史基建）
        reg.register("旧玩具", Box::new(super::JiuWanJuTrait));
        reg.register("蒸汽革命", Box::new(super::ZhengQiGeMingTrait));
        // ADR-042 批次 2：能耗覆写型（能耗总和基建）
        reg.register("基因编辑", Box::new(super::JiYinBianJiTrait));
        // ADR-042 批次 2：状态 tick 监听型
        reg.register("月相", Box::new(super::YueXiangTrait));
        // ADR-042 批次 2：印记转换型
        reg.register("与星星同行", Box::new(super::YuXingXingTongXingTrait));
        // ADR-042 批次 2（第二轮）：bench 监听 + 能量型
        reg.register("盗魂铃", Box::new(super::DaoHunLingTrait));
        // ADR-042 批次 2（第二轮）：入场空槽填充型（敌方最近技能追踪基建）
        reg.register("翻垃圾桶", Box::new(super::FanLaJiTongTrait));
        // ADR-042 批次 2（第二轮）：击败窃取 + 攻击自损型
        reg.register("铭记于月亮", Box::new(super::MingJiYuYueLiangTrait));
        // ADR-042 批次 2（第二轮）：传动累计兑换型（传动消耗追踪基建）
        reg.register("风速仪", Box::new(super::FengSuYiTrait));
        // ADR-042 批次 2（第三轮）：受击可变状态型（新钩子 on_after_taking_damage_mut）
        reg.register("乌龟塔理论", Box::new(super::WuGuiTaLiLunTrait));
        // ADR-042：秋收按白板处理（用户裁决 2026-09-16：草系环境语义缺失，
        // 登记为数据债 DBT-ENGINE-002，收敛后按描述实现）
        reg.register("秋收", Box::new(super::NoTrait));
        reg
    }

    /// 注册一个特性。
    pub fn register(&mut self, name: &str, trait_impl: Box<dyn Trait>) {
        let mut handler = trait_impl;
        handler.bind_parameters(&self.rules);
        self.traits.insert(name.to_string(), handler);
    }

    /// 按特性名解析特性实例。
    ///
    /// 未注册的特性名返回 None。
    pub fn resolve(&self, name: &str) -> Option<&dyn Trait> {
        self.traits.get(name).map(|b| b.as_ref())
    }


    /// 获取所有已注册的特性名。
    pub fn registered_names(&self) -> Vec<&str> {
        self.traits.keys().map(|s| s.as_str()).collect()
    }

    /// 该特性的规则能力描述（分析/配置消费；未实现/未注册返回空）。
    ///
    /// 来源 = 特性实现自身的 [`Trait::rule_capabilities`]，不是描述文本。
    pub fn rule_capabilities(
        &self,
        name: &str,
    ) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        self.resolve(name)
            .map(|t| t.rule_capabilities())
            .unwrap_or_default()
    }

    /// 查询特性增益是否永久（换人后不消失）。
    ///
    /// 用于 [PetBattleState.clearTraitBuffs] 判断哪些条目保留。
    /// 未注册特性返回 false。
    pub fn is_permanent(&self, name: &str) -> bool {
        self.resolve(name).map(|t| t.is_permanent()).unwrap_or(false)
    }

    /// 查询持有指定特性精灵的初始能量值。
    ///
    /// 用于引擎初始化 [PetBattleState] 时确定 energy 字段。
    /// 未注册特性或 traitName 为 null 时返回默认值 10。
    ///
    /// 典型示例："地脉" 精灵初始能量为 0。
    pub fn initial_energy_for(&self, name: Option<&str>) -> i32 {
        name.and_then(|n| self.resolve(n)).map(|t| t.initial_energy()).unwrap_or(self.rules.param_i32(512, 10))
    }

    /// 查询持有指定特性精灵的能量上限。
    ///
    /// 用于跨特性能量给予时查询目标精灵的上限（而非硬编码 10）。
    /// 未注册特性或 traitName 为 null 时返回默认值 10。
    ///
    /// 典型示例："多人宿舍" 精灵的能量上限为 999。
    pub fn energy_cap_for(&self, name: Option<&str>) -> i32 {
        name.and_then(|n| self.resolve(n)).map(|t| t.energy_cap()).unwrap_or(self.rules.param_i32(510, 10))
    }

    /// 查询持有指定特性精灵的初始生命百分比。
    ///
    /// 用于引擎初始化 [PetBattleState] 时确定 currentHp 字段。
    /// 未注册特性或 traitName 为 null 时返回默认值 1.0（满血入场）。
    ///
    /// 典型示例："盘根木" 精灵初始生命为 10%（返回 0.10）。
    pub fn initial_hp_percent_for(&self, name: Option<&str>) -> f64 {
        name.and_then(|n| self.resolve(n)).map(|t| t.initial_hp_percent()).unwrap_or(1.0)
    }

    /// 查询条件型被动属性加成倍率。
    ///
    /// 用于 [PetBattleState.toPetStats] 调用，供 mapper 等无 sideIdx 上下文的
    /// 调用方使用，可对场下精灵也查询加成。
    ///
    /// [name] 为 null 或未注册时返回 0.0（无加成）。
    /// [stat] 区分 'attack'/'defense'/'speed'，'defense' 通道同时应用到双防。
    ///
    /// 典型示例："保守派" — 自己技能当前实际总能耗 < 4 时，双防 +80%。
    pub fn conditional_stat_bonus_for(&self, name: Option<&str>, pet: &PetBattleState, stat: &str) -> f64 {
        name.and_then(|n| self.resolve(n))
            .map(|t| t.get_conditional_stat_bonus(pet, stat))
            .unwrap_or(0.0)
    }
}

impl Default for TraitRegistry {
    fn default() -> Self {
        Self::new()
    }
}

/// F-43③b（2026-10-07 用户口径）：协议注入路径的命格扣减——与引擎 `faint_handler`
/// **同一规则源**（本注册表的特性实现），供 wasm/FFI 注入链在「按名置阵亡」时调用
///（注入路径此前直接置 `fainted` 绕过 faint_handler ⇒ 命格恒 4 不动）。
///
/// 非 1 命扣减家族（图鉴特性文本 + 用户口径核实）：诈死（卡瓦重家，力竭少扣 1）／
/// 飓风（翼王家，被敌方精灵击败额外扣 1）／付给恶魔的赎价（帕尔家，击杀敌方额外扣 1 +
/// 被击败额外扣 1）／御驾亲征（棋契陛下=棋齐垒/棋祈督/棋绮后黑棋分支，力竭扣 4）。
///
/// - `killed_by_opponent_pet=false`（状态 tick/共鸣致死）时「被敌方精灵击败」类**额外**
///   扣减不生效；御驾亲征（力竭即扣）与诈死（力竭少扣）为无条件语义不受门控。
/// - 诈死「最后一命不生效」守卫读 `victim_side_lives`（经临时态传给特性实现）。
pub fn lives_loss_on_faint_by_traits(
    victim_trait: Option<&str>,
    killer_trait: Option<&str>,
    killed_by_opponent_pet: bool,
    victim_side_lives: i32,
) -> i32 {
    let registry = TraitRegistry::default_registry();
    // 诈死守卫需读阵亡方 lives ⇒ 经最小状态传入（BattleState::default 的 sides 为空，
    // 必须显式构造；其余特性实现对 state 无依赖）。
    let mut stub = crate::models::battle_state::BattleState::new(vec![
        crate::models::battle_state::BattleSide::new(Default::default(), Vec::new()),
        crate::models::battle_state::BattleSide::new(Default::default(), Vec::new()),
    ]);
    stub.sides[0].lives = victim_side_lives;
    let reduction = victim_trait
        .and_then(|t| registry.resolve(t))
        .map(|t| t.get_life_loss_reduction_on_faint(&stub, 0))
        .unwrap_or(0);
    // 负减损 = 「被敌方击败」类额外扣（飓风/赎价阵亡方视角）——仅被敌方精灵击败时生效；
    // 御驾亲征/诈死为「力竭即」语义，无条件。
    let unconditional = matches!(victim_trait, Some("御驾亲征") | Some("诈死"));
    let reduction = if reduction < 0 && !killed_by_opponent_pet && !unconditional {
        0
    } else {
        reduction
    };
    let extra = if killed_by_opponent_pet {
        killer_trait
            .and_then(|t| registry.resolve(t))
            .map(|t| {
                t.get_opponent_life_loss_extra_on_faint(
                    &stub,
                    1,
                    0,
                    crate::abilities::ability_hooks::DamageSource::MainSkill,
                )
            })
            .unwrap_or(0)
    } else {
        0
    };
    (1 - reduction + extra).clamp(0, 999)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// F-43③b：协议注入命格扣减——四家族规则向量（图鉴特性文本 + 用户口径 2026-10-07）。
    #[test]
    fn test_lives_loss_on_faint_by_traits() {
        // 无特性基线：被敌方击杀 = 1。
        assert_eq!(lives_loss_on_faint_by_traits(None, None, true, 4), 1);
        // 不朽（骨龙家）：官方文本只写「力竭4回合后复活」，无生命格减免 ⇒ 基线 1
        // （2026-12-23 实机报障修复：实现曾越权免扣，行为回归见 tests/revive_faint_life_loss.rs）。
        assert_eq!(lives_loss_on_faint_by_traits(Some("不朽"), None, true, 4), 1);
        // 诈死（卡瓦重家）：少损失 1 点魔力，最后一命同样生效（375124 T24 实证 ⇒ 0）。
        assert_eq!(lives_loss_on_faint_by_traits(Some("诈死"), None, true, 4), 0);
        assert_eq!(lives_loss_on_faint_by_traits(Some("诈死"), None, true, 1), 0);
        // 飓风（翼王家）：被敌方击败 2；状态 tick 致死（非被击败）1。
        assert_eq!(lives_loss_on_faint_by_traits(Some("飓风"), None, true, 4), 2);
        assert_eq!(lives_loss_on_faint_by_traits(Some("飓风"), None, false, 4), 1);
        // 赎价（帕尔家）阵亡方视角：被击败 2；击杀方视角：受害方多扣 1 ⇒ 2。
        assert_eq!(lives_loss_on_faint_by_traits(Some("付给恶魔的赎价"), None, true, 4), 2);
        assert_eq!(lives_loss_on_faint_by_traits(None, Some("付给恶魔的赎价"), true, 4), 2);
        // 御驾亲征（棋契陛下）：力竭扣 4，无条件（非被击败也扣）。
        assert_eq!(lives_loss_on_faint_by_traits(Some("御驾亲征"), None, true, 4), 4);
        assert_eq!(lives_loss_on_faint_by_traits(Some("御驾亲征"), None, false, 4), 4);
        // 叠加：飓风阵亡方 + 赎价击杀方 = 1 + 1 + 1 = 3。
        assert_eq!(
            lives_loss_on_faint_by_traits(Some("飓风"), Some("付给恶魔的赎价"), true, 4),
            3
        );
    }
    
    
    use crate::models::pet_battle_state::PetBattleState;

    /// 测试用特性 A：永久增益，初始能量 0，能量上限 999，初始生命 10%。
    struct TestTraitA;
    impl Trait for TestTraitA {
        fn is_permanent(&self) -> bool { true }
        fn initial_energy(&self) -> i32 { 0 }
        fn energy_cap(&self) -> i32 { 999 }
        fn initial_hp_percent(&self) -> f64 { 0.1 }
        fn get_conditional_stat_bonus(&self, _pet: &PetBattleState, stat: &str) -> f64 {
            if stat == "defense" { 0.8 } else { 0.0 }
        }
    }

    /// 测试用特性 B：非永久，默认值。
    struct TestTraitB;
    impl Trait for TestTraitB {}

    #[test]
    fn test_empty_registry() {
        let reg = TraitRegistry::new();
        assert!(reg.resolve("nonexistent").is_none());
        assert!(reg.registered_names().is_empty());
        assert!(!reg.is_permanent("nonexistent"));
        assert_eq!(reg.initial_energy_for(Some("nonexistent")), 10);
        assert_eq!(reg.initial_energy_for(None), 10);
        assert_eq!(reg.energy_cap_for(Some("nonexistent")), 10);
        assert_eq!(reg.energy_cap_for(None), 10);
        assert_eq!(reg.initial_hp_percent_for(Some("nonexistent")), 1.0);
        assert_eq!(reg.initial_hp_percent_for(None), 1.0);
        assert_eq!(reg.conditional_stat_bonus_for(Some("nonexistent"), &PetBattleState::default(), "defense"), 0.0);
        assert_eq!(reg.conditional_stat_bonus_for(None, &PetBattleState::default(), "defense"), 0.0);
    }

    #[test]
    fn test_register_and_resolve() {
        let mut reg = TraitRegistry::new();
        reg.register("test_a", Box::new(TestTraitA));
        reg.register("test_b", Box::new(TestTraitB));

        assert!(reg.resolve("test_a").is_some());
        assert!(reg.resolve("test_b").is_some());
        assert!(reg.resolve("nonexistent").is_none());

        let names = reg.registered_names();
        assert_eq!(names.len(), 2);
        assert!(names.contains(&"test_a"));
        assert!(names.contains(&"test_b"));
    }

    #[test]
    fn test_is_permanent() {
        let mut reg = TraitRegistry::new();
        reg.register("test_a", Box::new(TestTraitA));
        reg.register("test_b", Box::new(TestTraitB));

        assert!(reg.is_permanent("test_a"));
        assert!(!reg.is_permanent("test_b"));
        assert!(!reg.is_permanent("nonexistent"));
    }

    /// 累积型百分比特性的「层数 → 属性通道」全表回归（2026-09-21 接线）。
    ///
    /// 这批特性此前只写 `trait_buffs` 层数、**无 stat 读取方** ⇒ 加成完全不生效
    /// （面板看得见层数、伤害无变化）。本测试逐条锁定「每层倍率 + 命中通道」，
    /// 数值真源 = 官方描述文本（L1-018 / CORR-BATTLE-003）：
    /// 蓄电池/指挥家/超级电池 按官方文案为 30%/30%/40%（参考端常量曾写 20%/20%/30%）。
    #[test]
    fn accumulated_percent_trait_channels_are_wired() {
        let reg = TraitRegistry::default_registry();
        // (特性名, trait_buffs key, 通道, 每层倍率)
        let cases: &[(&str, &str, &str, f64)] = &[
            ("专注力", "专注力", "physicalAttack", 0.20),
            ("全神贯注", "全神贯注", "physicalAttack", 0.20),
            ("助燃", "助燃", "attack", 0.20),
            ("爆燃", "爆燃", "attack", 0.30),
            ("蓄电池", "蓄电池", "attack", 0.30),
            ("指挥家", "指挥家", "attack", 0.30),
            ("超级电池", "超级电池", "attack", 0.40),
            ("渗透", "渗透", "attack", 0.05),
            ("恶魔的晚宴", "恶魔的晚宴", "attack", 0.50),
            ("最好的伙伴", "最好的伙伴", "attack", 0.20),
            ("鼓气", "鼓气", "attack", 0.20),
            ("三鼓作气", "三鼓作气", "attack", 0.20),
            ("虫群鼓舞", "虫群鼓舞", "attack", 0.10),
            ("先知", "先知", "attack", 0.50),
            ("图书守卫者", "图书守卫者", "attack", 1.00),
        ];
        for (name, key, stat, per_stack) in cases {
            let mut pet = PetBattleState::default();
            pet.spec.trait_name = Some((*name).to_string());
            pet.trait_buffs.insert((*key).to_string(), 3);
            let got = reg.conditional_stat_bonus_for(Some(name), &pet, stat);
            assert!(
                (got - 3.0 * per_stack).abs() < 1e-9,
                "{name} 的 {stat} 通道应命中（3 层 × {per_stack} = {}），实际 {got}",
                3.0 * per_stack
            );
            // 0 层 = 0 加成（不得留最小加成）
            let mut zero = PetBattleState::default();
            zero.spec.trait_name = Some((*name).to_string());
            assert_eq!(
                reg.conditional_stat_bonus_for(Some(name), &zero, stat),
                0.0,
                "{name}：无层数时不得有加成"
            );
        }
    }

    /// 多通道特性：声明的每条通道都要命中（防单通道漏配）+ 未声明通道不得污染。
    #[test]
    fn multi_channel_traits_hit_every_declared_channel() {
        let reg = TraitRegistry::default_registry();
        // (特性名, key, [(通道, 每层倍率)])
        let cases: &[(&str, &str, &[(&str, f64)])] = &[
            ("最好的伙伴", "最好的伙伴", &[("defense", 0.20), ("speed", 0.20)]),
            ("虫群鼓舞", "虫群鼓舞", &[("defense", 0.10), ("speed", 0.10)]),
            ("鼓气", "鼓气", &[("defense", 0.20)]),
            ("三鼓作气", "三鼓作气", &[("defense", 0.20)]),
            ("渗透", "渗透", &[("defense", 0.05)]),
        ];
        for (name, key, channels) in cases {
            let mut pet = PetBattleState::default();
            pet.spec.trait_name = Some((*name).to_string());
            pet.trait_buffs.insert((*key).to_string(), 2);
            for (stat, per_stack) in *channels {
                let got = reg.conditional_stat_bonus_for(Some(name), &pet, stat);
                assert!(
                    (got - 2.0 * per_stack).abs() < 1e-9,
                    "{name} 的 {stat} 通道应命中（2 层 × {per_stack}），实际 {got}"
                );
            }
        }
        // 仅物攻通道不得污染其他通道（原用户反馈场景：音速犬「专注力」误影响到魔攻/防御）
        let mut pet = PetBattleState::default();
        pet.spec.trait_name = Some("专注力".to_string());
        pet.trait_buffs.insert("专注力".to_string(), 5);
        for stat in ["attack", "defense", "magicAttack", "physicalDefense", "speed"] {
            assert_eq!(
                reg.conditional_stat_bonus_for(Some("专注力"), &pet, stat),
                0.0,
                "专注力为「仅物攻」通道，不得影响 {stat}"
            );
        }
    }

    /// 换人清理：永久特性增益（is_permanent 特性）层数保留，非永久与内部标记清空。
    ///
    /// 对齐 Dart `clearTraitBuffs(keepPredicate: (name) => isTraitBuffPermanent(name))`。
    #[test]
    fn permanent_trait_buffs_survive_switch_clear() {
        let reg = TraitRegistry::default_registry();
        let mut pet = PetBattleState::default();
        pet.spec.trait_name = Some("蓄电池".to_string());
        pet.trait_buffs.insert("蓄电池".to_string(), 2); // 永久（is_permanent = true）
        pet.trait_buffs.insert("爆燃".to_string(), 1); // 永久
        pet.trait_buffs.insert("专注力".to_string(), 5); // 非永久
        pet.trait_buffs.insert("_蓄电池_入场标记".to_string(), 1); // 内部标记
        pet.clear_trait_buffs(&|name| reg.is_permanent(name), false);

        assert_eq!(
            pet.trait_buffs.get("蓄电池").copied(),
            Some(2),
            "永久特性增益应跨换人保留"
        );
        assert_eq!(pet.trait_buffs.get("爆燃").copied(), Some(1));
        assert_eq!(pet.trait_buffs.get("专注力"), None, "非永久特性增益应清除");
        assert_eq!(
            pet.trait_buffs.get("_蓄电池_入场标记"),
            None,
            "内部标记应清除（非注册特性名）"
        );
    }

    #[test]
    fn test_initial_energy_for() {
        let mut reg = TraitRegistry::new();
        reg.register("test_a", Box::new(TestTraitA));
        reg.register("test_b", Box::new(TestTraitB));

        assert_eq!(reg.initial_energy_for(Some("test_a")), 0);
        assert_eq!(reg.initial_energy_for(Some("test_b")), 10);
        assert_eq!(reg.initial_energy_for(Some("nonexistent")), 10);
        assert_eq!(reg.initial_energy_for(None), 10);
    }

    #[test]
    fn test_energy_cap_for() {
        let mut reg = TraitRegistry::new();
        reg.register("test_a", Box::new(TestTraitA));
        reg.register("test_b", Box::new(TestTraitB));

        assert_eq!(reg.energy_cap_for(Some("test_a")), 999);
        assert_eq!(reg.energy_cap_for(Some("test_b")), 10);
        assert_eq!(reg.energy_cap_for(Some("nonexistent")), 10);
        assert_eq!(reg.energy_cap_for(None), 10);
    }

    #[test]
    fn test_initial_hp_percent_for() {
        let mut reg = TraitRegistry::new();
        reg.register("test_a", Box::new(TestTraitA));
        reg.register("test_b", Box::new(TestTraitB));

        assert!((reg.initial_hp_percent_for(Some("test_a")) - 0.1).abs() < 1e-10);
        assert!((reg.initial_hp_percent_for(Some("test_b")) - 1.0).abs() < 1e-10);
        assert!((reg.initial_hp_percent_for(Some("nonexistent")) - 1.0).abs() < 1e-10);
        assert!((reg.initial_hp_percent_for(None) - 1.0).abs() < 1e-10);
    }

    #[test]
    fn test_conditional_stat_bonus_for() {
        let mut reg = TraitRegistry::new();
        reg.register("test_a", Box::new(TestTraitA));
        reg.register("test_b", Box::new(TestTraitB));

        assert!((reg.conditional_stat_bonus_for(Some("test_a"), &PetBattleState::default(), "defense") - 0.8).abs() < 1e-10);
        assert!((reg.conditional_stat_bonus_for(Some("test_a"), &PetBattleState::default(), "attack") - 0.0).abs() < 1e-10);
        assert!((reg.conditional_stat_bonus_for(Some("test_b"), &PetBattleState::default(), "defense") - 0.0).abs() < 1e-10);
        assert!((reg.conditional_stat_bonus_for(Some("nonexistent"), &PetBattleState::default(), "defense") - 0.0).abs() < 1e-10);
        assert!((reg.conditional_stat_bonus_for(None, &PetBattleState::default(), "defense") - 0.0).abs() < 1e-10);
    }
}
