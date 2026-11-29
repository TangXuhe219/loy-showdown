# 设备断言运行器（App 已在详情页，跳过导航）
node tools/consistency/spec_check_android.mjs --spec temp_references/docs/consistency_specs/pet_detail_page.spec.json --locators tools/consistency/locators/pet_detail_page.android.json --device --report tools/consistency/reports/pet_detail.android.json *> tools/consistency/run4.log 2>&1
Write-Output "EXITCODE=$LASTEXITCODE"
