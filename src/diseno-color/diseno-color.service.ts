import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CreateDisenoColorDto } from './dto/create-diseno-color.dto';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class DisenoColorService {

    constructor(private prisma: PrismaService) { }

    async create(data: CreateDisenoColorDto) {
        // 1. Validar diseño
        const diseno = await this.prisma.disenos.findUnique({
            where: { id: data.diseno_id },
        });

        if (!diseno) {
            throw new Error('Diseño no existe');
        }

        // 2. Validar color
        const color = await this.prisma.colores.findUnique({
            where: { id: data.color_id },
        });

        if (!color) {
            throw new Error('Color no existe');
        }

        // 3. Evitar duplicados
        const exists = await this.prisma.diseno_color.findUnique({
            where: {
                diseno_id_color_id: {
                    diseno_id: data.diseno_id,
                    color_id: data.color_id,
                },
            },
        });

        if (exists) {
            throw new Error('Esta combinación ya existe');
        }

        // 4. Crear
        return this.prisma.diseno_color.create({
            data,
            include: {
                disenos: true,
                colores: true,
            },
        });
    }

    async findAll() {
        return this.prisma.diseno_color.findMany({
            include: {
                disenos: true,
                colores: true,
            },
        });
    }

    async findByDiseno(disenoId: number) {
        return this.prisma.diseno_color.findMany({
            where: {
                diseno_id: disenoId,
            },
            include: {
                colores: true,
            },
        });
    }

async delete(id: number) {
    // 1. Verificar que la variante exista
    const variante = await this.prisma.diseno_color.findUnique({
        where: { id },
    });

    if (!variante) {
        throw new NotFoundException('Variante de diseño no encontrada');
    }

    // 2. Proteger la variante original
    if (variante.descripcion === 'Color original') {
        throw new BadRequestException(
            'No se puede eliminar el color original del diseño',
        );
    }

    // 3. Ejecutar las comprobaciones y eliminación en una transacción
    return this.prisma.$transaction(async (tx) => {

        // Comprobar stock en todas las matrices y sucursales
        const stock = await tx.inventario_color.aggregate({
            where: {
                diseno_color_id: id,
            },
            _sum: {
                cantidad: true,
            },
        });

        const cantidadTotal = stock._sum.cantidad ?? 0;

        if (cantidadTotal > 0) {
            throw new BadRequestException(
                `No se puede eliminar esta variante porque tiene ${cantidadTotal} unidades en inventario. Realiza un AJUSTE para dejar su stock en cero.`,
            );
        }

        // Comprobar movimientos históricos
        const movimientos = await tx.movimientos_inventario_color.count({
            where: {
                diseno_color_id: id,
            },
        });

        if (movimientos > 0) {
            throw new BadRequestException(
                'No se puede eliminar esta variante porque está asociada a movimientos de inventario históricos.',
            );
        }

        // Comprobar ventas históricas
        const ventas = await tx.detalle_ventas.count({
            where: {
                diseno_color_id: id,
            },
        });

        if (ventas > 0) {
            throw new BadRequestException(
                'No se puede eliminar esta variante porque está asociada a ventas registradas.',
            );
        }

        // Eliminar registros de inventario sin stock
        await tx.inventario_color.deleteMany({
            where: {
                diseno_color_id: id,
            },
        });

        // Eliminar la variante
        return tx.diseno_color.delete({
            where: { id },
        });
    });
}   
async asignarColorOriginal(id: number, colorId: number) {
    if (!Number.isInteger(colorId) || colorId <= 0) {
        throw new BadRequestException('Selecciona un color válido');
    }

    return this.prisma.$transaction(async (tx) => {
        // 1. Buscar la variante original
        const variante = await tx.diseno_color.findUnique({
            where: { id },
        });

        if (!variante) {
            throw new NotFoundException('Variante de diseño no encontrada');
        }

        if (variante.color_id !== null) {
            throw new BadRequestException(
                'Este registro no corresponde a una variante original pendiente de asignación',
            );
        }

        // 2. Verificar que el color exista
        const color = await tx.colores.findUnique({
            where: { id: colorId },
        });

        if (!color) {
            throw new NotFoundException('El color seleccionado no existe');
        }

        // 3. Evitar que el diseño tenga ese color asignado a otra variante
        const colorAsignado = await tx.diseno_color.findFirst({
            where: {
                diseno_id: variante.diseno_id,
                color_id: colorId,
                id: { not: id },
            },
        });

        if (colorAsignado) {
            throw new BadRequestException(
                'Este color ya está asignado a otra variante del diseño',
            );
        }

        // 4. Actualizar el registro original
        return tx.diseno_color.update({
            where: { id },
            data: {
                color_id: colorId,
                descripcion: 'Color original',
            },
            include: {
                disenos: true,
                colores: true,
            },
        });
    });
}
  

}
