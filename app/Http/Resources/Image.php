<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * @OA\Schema(
 *     title="Image",
 *     schema="Image",
 *     description="An image of a Device",
 *     @OA\Property(
 *          property="id",
 *          title="id",
 *          description="The unique id of this image",
 *          format="number",
 *          example="1"
 *     ),
 *     @OA\Property(
 *          property="path",
 *          title="path",
 *          description="The path to the image",
 *          format="string",
 *          example="true"
 *     ),
 *     @OA\Property(
 *          property="client_uuid",
 *          title="client_uuid",
 *          description="Made up by the app that attached this image, so that it can remove it if it never learnt the id. Null for images attached any other way.",
 *          type="string",
 *          format="uuid",
 *          nullable=true,
 *          example="0b3a1d52-6d1f-4a0e-9f5e-2a0c9a6a3c11"
 *     ),
 * )
 */

class Image extends JsonResource
{
    /**
     * Transform the resource into an array.
     */
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->idimages,
            'idxref' => $this->idxref,
            'path' => $this->path,
            // Some callers hand over rows that were selected without this column.
            'client_uuid' => $this->resource->client_uuid ?? null,
        ];
    }
}
