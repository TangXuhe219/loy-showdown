package com.loyshowdown.core.data.model

/**
 * 进化链收敛池（链级单一真相源，2026-10-15 抽取）：每条链只留**常驻最高阶**形态、
 * 排除首领形态。
 *
 * 用户口径（2026-09-30，CORR-DEX-004 系；2026-10-15 用户反馈扩展到 AI 组队
 * 「AI 选精灵总是非最高阶的精灵」）：实战基本只携带最高阶——低阶物种入池会让
 * 少数链霸占威胁位 / AI 队出现未进化形态；首领形态（form_type='leader'）为
 * 战斗内临时进化最终形态，不可携带，永不入池。
 *
 * 同名同义镜像：Web `chainFinalFamilies`（petCatalog.ts）。消费方：
 * [TeamEditViewModel.chainFinalForms]（威胁池/反制候选池，原私有实现抽取）与
 * [AiRandomTeamSampler]（AI 随机组队，2026-10-15 修复前 distinctBy 保链内首条
 * = 基础形态恒入队的缺陷）。
 *
 * 链键口径（与 Web chainKeyOf / AiRandomTeamSampler.familyKeyOf 一致）：
 * familyId 优先，空串（数据缺口）退化为形态自身 id 隔离，避免不同家族被误并。
 * 平阶（分支进化多顶点）取列表序在前者（严格大于才替换）。
 *
 * 纯函数无平台依赖，可脱离 Android 单测（L2-004 / F12）。
 */
object ChainFinalForms {

    /** 链键：familyId 优先，空串（数据缺口）退化到形态 id 隔离。 */
    fun chainKeyOf(pet: PetForm): String =
        pet.familyId.ifBlank { "uid:${pet.id}" }

    /**
     * 链级收敛：排除首领形态（formType='leader' 权威判定），每链保留
     * [PetForm.evolutionStage] 最高者；输出保持输入插入序。
     */
    fun of(pets: List<PetForm>): List<PetForm> {
        val byChain = LinkedHashMap<String, PetForm>()
        for (pet in pets) {
            if (pet.formType == "leader") continue
            val key = chainKeyOf(pet)
            val current = byChain[key]
            if (current == null || pet.evolutionStage > current.evolutionStage) {
                byChain[key] = pet
            }
        }
        return byChain.values.toList()
    }
}
