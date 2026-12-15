
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    IsInt,
    IsOptional,
    IsString,
    IsNotEmpty,
    IsNumber,
    IsArray,
    ValidateNested,
    ArrayMinSize,
    Min,
} from "class-validator";
import { Type } from "class-transformer";

export class MovimientoColorDto {
    @ApiProperty({ example: 1, description: 'ID de la variante de color del diseño' })
    @IsInt()
    @Min(1)
    diseno_color_id!: number;

    @ApiProperty({ example: 3, description: 'Cantidad de unidades de esta variante' })
    @IsInt()
    @Min(1)
    cantidad!: number;
}

export class CreateMovimientoDto {

    

    @ApiPropertyOptional({ example: 1 })
    @IsOptional()
    @IsInt()
    diseno_id?: number | null;

    @ApiPropertyOptional({ example: 5 })
    @IsOptional()
    @IsNumber()
    nodo_id?: number;

    @ApiPropertyOptional({ example: 1 })
    @IsOptional()
    @IsInt()
    sucursal_origen_id?: number;

    @ApiPropertyOptional({ example: 2 })
    @IsOptional()
    @IsInt()
    sucursal_destino_id?: number;

    @ApiProperty({ example: 'TRASLADO' })
    @IsString()
    @IsNotEmpty()
    tipo_movimiento!: string;

    @ApiProperty({ example: 5 })
    @IsInt()
    @Min(1)
    cantidad!: number;

    @ApiProperty({
        type: [MovimientoColorDto],
        example: [
            { diseno_color_id: 1, cantidad: 3 },
            { diseno_color_id: 2, cantidad: 1 },
            { diseno_color_id: 3, cantidad: 1 },
        ],
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => MovimientoColorDto)
    colores!: MovimientoColorDto[];

    @ApiPropertyOptional({ example: 'Guía #123' })
    @IsOptional()
    @IsString()
    referencia?: string;

    @ApiPropertyOptional({ example: 'Traslado de matriz a sucursal Ibarra' })
    @IsOptional()
    @IsString()
    observacion?: string;

    @ApiPropertyOptional({ example: 1 })
    @IsOptional()
    @IsInt()
    usuario_id?: number;

    @ApiPropertyOptional({ example: 1 })
    @IsOptional()
    @IsInt()
    usuario_confirmacion_id?: number;

    @ApiPropertyOptional({ example: 20 })
    @IsOptional()
    @IsInt()
    cantidad_confirmada?: number;

    @ApiPropertyOptional({ example: '2026-04-29T16:20:39.101Z' })
    @IsOptional()
    @IsString()
    fecha_confirmacion?: string;

   
}
