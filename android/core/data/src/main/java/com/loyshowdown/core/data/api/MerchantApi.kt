package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/** 商城 API（对齐 Flutter merchant_api_client）。 */
interface MerchantApi {
    @GET("merchant/products")
    suspend fun getProducts(): Response<JsonObject>

    @POST("merchant/purchase")
    suspend fun purchase(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @GET("merchant/orders")
    suspend fun getOrders(
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}